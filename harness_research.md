# Harness research: the Vercel AI SDK, and what else is out there

* **Author:** Arthur G.
* **Status:** Research input to the harness design draft
* **Date:** 2026-11-16

---

## 0. How to read this

Two sources, and the difference matters:

- **"Verified locally"** means I read it in `node_modules` — the exact version this repo
  pins — or in this repo's own source.
- **"Upstream"** means I read it in the vendor's docs or repository. Upstream describes
  versions we do not have installed. Where the two disagree, the local one wins.

Nothing under `quarantine/` was read. Everything about the project in here comes from
`docs/`, from `packages/`, `apps/`, `goofs/`, and from the code itself.

One framing note, because the word "harness" is doing two jobs in this industry and
picking the wrong one is how a design goes sideways:

| Word | Means | Who uses it that way |
|---|---|---|
| **Toolkit** | Primitives for calling models. You write the loop. | Vercel AI SDK |
| **Framework** | Agents, workflows, memory, evals, tracing — you assemble them. | Mastra, OpenAI Agents SDK, LangGraph |
| **Harness** | A finished agent loop with sessions, sandbox, and tools. | Claude Code, Codex, OpenCode, Cline, Pi |
| **Runtime** | Durable execution: checkpoints, resumes, schedules. | LangGraph, Temporal, eve |

Our project wants a **harness we own** — a finished loop, in our repo, that we can edit.
That is the smallest of the four categories and the one with the least off-the-shelf
support, which is the whole reason this design is a design and not a `npm install`.

---

# Part A — How the Vercel AI SDK works

## A1. Three layers

| Layer | Package | What it is |
|---|---|---|
| Core | `ai` | `generateText`, `streamText`, `generateObject`, `tool()`, the agent classes. Node, no React. |
| UI | `@ai-sdk/react`, `@ai-sdk/vue`, … | `useChat`, `useCompletion` — React hooks for a chat box. |
| Providers | `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/deepseek`, `@ai-sdk/gateway`, … | One adapter per vendor. |

We only ever want Core plus whichever provider adapter the configured vendor needs. The
UI layer is irrelevant: our agent produces a bundle of files, not a chat transcript.

Verified locally, this repo has `@ai-sdk/anthropic@4.0.39`, `@ai-sdk/openai@4.0.42`,
`@ai-sdk/deepseek@3.0.31`, `@ai-sdk/gateway@4.0.52` installed.

## A2. The model abstraction

Everything rests on one interface. A provider adapter implements
`LanguageModel`, which has two methods:

- `doGenerate(...)` — one non-streaming call
- `doStream(...)` — one streaming call

The adapter's whole job is to translate that vendor's wire format (Anthropic's
`tool_use` blocks, OpenAI's `function_call`, DeepSeek's chat completions) into a common
shape: a list of content parts, a list of tool calls, and a usage record.

**This is the reason the AI SDK is worth using here.** Our pricing is per-vendor and our
vendor is configurable (`docs/Business Model.md`: "we take roughly a 30% margin on top of
all external API costs… the margin sits on top"), and `docs/Architecture.md` says the
speech and LLM vendors are "swappable backends, not product choices." A hand-written loop
against one vendor's REST API would have to be rewritten per vendor. The adapter is the
seam that makes "swap the vendor" a config change.

## A3. `generateText`: one call, many steps

This is the function the harness will drive. Its shape:

```ts
const result = await generateText({
  model,                    // a LanguageModel
  instructions | system,    // the system prompt
  prompt | messages,        // the user turn, or a message history
  tools,                    // the tool set
  stopWhen,                 // when to stop looping
  maxOutputTokens,          // per model call — see A8
  providerOptions,          // vendor flags (reasoning effort, etc.)
});
```

The important part is that **one call of `generateText` may contain many steps**.

A *step* is: one model call → the tool calls that call produced → the execution of those
tool calls → their results fed back. If the model then asks for another tool, that is step
2. `result.steps` is the array of steps; `result.usage` is the sum of all of them
(verified locally — the SDK's own doc comment says "The total token usage of all steps.
When there are multiple steps, the usage is the sum of all step usages").

So `generateText` is not "ask the model once." It is "run the model until a stop
condition fires." The stop condition is what makes it a loop rather than a call.

**Default behaviour:** one step. Verified locally and confirmed upstream in the AI SDK 7
release notes — `generateText` and `streamText` stop after one step unless you set
`stopWhen`. This is the setting people forget when they move code from `ToolLoopAgent`.

## A4. Tools

```ts
import { tool } from "ai";

const readSurface = tool({
  description: "One terse line, in the system prompt on every call.",
  inputSchema: z.object({ name: z.string() }),
  execute: async ({ name }) => { /* returns a string */ },
});
```

Four things to know:

1. **`inputSchema` is a Zod schema.** The SDK converts it to JSON Schema for the vendor
   and validates the model's arguments against it. If the model emits arguments that don't
   fit, the SDK rejects the call — the model does not get to pass garbage into `execute`.
   We use Zod 4.4.3 in this repo, which is what `ai@7` expects.
2. **`description` is not decoration.** It is in the prompt on every call. Every tool
   description is a fixed per-call tax. The existing `packages/codegen/src/tools.ts` gets
   this right — its `lookup` tool collapses three earlier lookups into one call because
   three tools means three descriptions to choose between.
3. **`execute`'s return value becomes the tool result.** The SDK wraps it in a tool
   message the model reads on the next turn. If `execute` throws, the SDK turns it into an
   error result and the model sees the error — it does not crash the run. (Our own code
   relies on this: `packages/codegen/src/agent.ts` catches inside `translateTool` to log a
   `tool-result` row before rethrowing.)
4. **Tool calls in one step run concurrently by default.** Upstream added
   `toolCallConcurrency` in `7.0.140` to force them sequential. **Not in our pinned
   `7.0.66`** — see A10. Our tools have ordering side effects (`edit_file` then
   `run_tests`), so this is on the upgrade checklist.
5. **An `execute` that only throws breaks the SDK's inference.** Verified against the
   pinned `7.0.66`: a body whose only statement is `throw` infers a return type of
   `never`, and `never` collapses the SDK's inference — `inputSchema` is then checked
   against `FlexibleSchema<never>` and the call does not compile, whatever the schema
   is and however the arguments are typed. Writing the return type out
   (`execute: async (args): Promise<string> => { throw … }`) fixes it, and the
   arguments are then inferred from the schema as usual. Worth knowing because the
   natural way to stub a tool is a body that throws.

   The same friction is why the existing `packages/codegen/src/tools.ts` keeps its own
   `CodegenTool` shape instead of using the SDK's helper directly. The harness does
   not need that indirection — the explicit return type is enough — but it is the
   reason the shape exists.

## A5. Stop conditions

```ts
stopWhen: [hasToolCall("submit_answer"), stepCountIs(12), myBudgetCondition]
```

`stopWhen` takes one condition or an array of them (verified locally:
`stopWhen?: Arrayable<StopCondition<...>>`). A condition is a plain function:

```ts
type StopCondition = (options: { steps: Array<StepResult> }) => boolean | PromiseLike<boolean>;
```

The SDK ships exactly two: `stepCountIs(n)` and `hasToolCall(name)`.

**There is no money-based stop condition.** Verified locally: `totalOutputTokensIs` does
not exist in the SDK. This repo already wrote its own — `packages/codegen/src/agent.ts:426`
— and it stays ours. This is a real gap in the SDK, not a missing import.

`hasToolCall` is the interesting one for us: it lets a *tool* be terminal. Our
`submit_answer` tool is terminal, which is what stops a round paying for several copies
of the same bundle. Upstream's own note on this pattern: without a terminal tool, the
loop runs to the step budget, takes the last answer, and throws the rest away.

## A6. Messages, and session continuation

`ModelMessage` is one of four shapes:

| Shape | Carries |
|---|---|
| `SystemModelMessage` | the system prompt |
| `UserModelMessage` | a user turn |
| `AssistantModelMessage` | the model's output: text, reasoning, and tool calls |
| `ToolModelMessage` | tool results, keyed by `toolCallId` |

The session primitive is `result.responseMessages` — verified locally, documented upstream
as "The accumulated response messages of all steps that were generated during the call."
It is an array of assistant and tool messages.

**That array is how a conversation continues.** Pass it back as `messages:` on the next
call and the model sees what it already said and did. This is what a session-based harness
is built on, and what this repo cannot currently do.

The current code does the opposite, on purpose. `packages/codegen/src/generate.ts:342`:

> A repair round is a fresh call, not a continued conversation.
>
> The alternative — appending each failed attempt to a message list — grows the context by a
> whole bundle per round and carries every earlier wrong answer along with it.

That is a measured decision, not an oversight. It constrains what "session-based" may mean
in this design — see Part C, question 3.

`prepareStep` is the other half: a hook called before every step, with access to the
messages so far, the model, and the tools. It is where context trimming lives — dropping
old messages when the history grows past a threshold.

## A7. Usage and metering

`result.usage` is `LanguageModelUsage`:

| Field | Meaning |
|---|---|
| `inputTokens` | prompt tokens, total |
| `inputTokenDetails.cacheReadTokens` | the subset served from the vendor's prefix cache |
| `outputTokens` | completion tokens, total |
| `outputTokenDetails.reasoningTokens` | the thinking half of the output, a subset |
| `totalTokens` | the sum |

Two of these are **subsets, not additions**. `cacheReadTokens` is already inside
`inputTokens`; `reasoningTokens` is already inside `outputTokens`. Adding them again
double-counts.

This matters more than it sounds. The product is priced off these numbers — `docs/Business
Model.md` puts a margin on top of external API costs, so a token counted twice is money
billed twice. And the vendor's own rates make the split matter: output is never cached and
prices at 3x cache-miss input. Our metering has to be exact about subsets, because the
pricing is.

`@goofs/llm` already does this correctly — `packages/llm/src/vendor.ts:534` (`usageOf`)
carries `cacheReadTokens` and `reasoningTokens` across as subsets and never adds them.
The harness should reuse `usageOf` rather than re-derive usage.

## A8. Two settings that bite

### `maxOutputTokens` is per model call, not per round

This is the single most expensive misunderstanding available in this SDK, and this repo
has already paid for it once. `packages/codegen/src/agent.ts:141`:

> Ceiling on output tokens for the **whole round**, across every step, as opposed to
> `maxOutputTokens`, which the SDK applies to each model call separately.
>
> This is the difference between a round that cannot cost more than v1 did and one that can
> cost 12× as much.

Verified locally: `maxOutputTokens` lives on `LanguageModelCallOptions` — "the values
that were embedded in this particular model call." With `stepCountIs(12)`, the exposure was
up to 384,000 output tokens for one round, against the 32,000 the v1 path allowed.

`result.usage.outputTokens` *is* the aggregate. But the SDK will not stop the loop when
the aggregate crosses a line — only our own stop condition will. The harness must carry
that condition.

### `Output.object()` fights the tool loop

The SDK offers structured output two ways. `Output.object()` works by adding a synthetic
`json` tool and forcing `toolChoice: "required"` with `disableParallelToolUse: true` —
which prevents the model from calling our real tools. `Output.json()` asks for JSON in
plain text, and some vendors wrap it in prose and a Markdown fence.

`packages/codegen/src/agent.ts:306` already concluded this and chose the third option:
expose the answer schema as a **real tool** the model calls when it is done
(`submit_answer`), with `toolChoice: "auto"`. The SDK validates the arguments against the
schema, so the answer arrives typed, with no text parsing anywhere. This repo's approach
is right and the harness should keep it.

## A9. `ToolLoopAgent`

The class version of A3+A4+A5. You construct it once with the model, tools and stop
conditions, then call it repeatedly:

```ts
const agent = new ToolLoopAgent({ model, tools, stopWhen });
const result = await agent.generate({ prompt });       // or { messages }
```

`generate` returns the same `GenerateTextResult` as `generateText`. It accepts
`messages: Array<ModelMessage>` (verified locally in `AgentCallParameters`), so it
supports session continuation too. It has a `prepareCall` hook for per-call overrides.

**Does the harness need it?** The class saves re-specifying model/tools/stopWhen on every
call. The harness will make one model and one tool set for the whole session, so the class
saves very little. The existing code calls `generateText` directly and that is not a
mistake. This is a small decision with a small answer: use `generateText` unless the
harness ends up needing `prepareCall`.

## A10. The version we are on, and what is missing from it

Verified locally, from `node_modules`:

| | pinned here | latest on npm |
|---|---|---|
| `ai` | **7.0.66** (published 2026-08-14) | **7.0.173** |

We are three months behind. Present in `7.0.66`, verified by reading the shipped
`.d.ts`:

`generateText`, `streamText`, `tool`, `ToolLoopAgent`, `Experimental_Agent`,
`stepCountIs`, `hasToolCall`, `prepareStep`, `experimental_repairToolCall`,
`experimental_refineToolInput`, `experimental_sandbox`, `toolApproval`,
`experimental_include` / `include`, `output` (`Output.object` / `Output.json`),
`responseMessages`, `maxOutputTokens`, `LanguageModelUsage` with the subset detail
fields.

**Not** present in `7.0.66` — each confirmed by grepping the shipped types for the
identifier and finding nothing:

| Missing | Upstream version | Why it matters to us |
|---|---|---|
| `toolCallConcurrency` | `7.0.140` (2026-10-14) | Our tools have ordering side effects (`edit_file` → `run_tests`). Without it, parallel tool calls in one step can interleave wrongly. **Mitigation available today**: serialize `execute` through a promise chain in the harness's tool wrapper, so only one tool body runs at a time regardless of what the SDK does. (`experimental_toolCallers` is *not* this — it expresses which tool may invoke which, for approval graphs, not ordering.) |
| `onStepError` | `7.0.154` (2026-10-26) | Fires when a step fails before producing a result — a provider throw, or a stream ending with no output. Without it, a provider failure surfaces as an exception out of `generateText` and we lose the partial spend. **Mitigation available today**: wrap the call and read `result.usage` off the error where possible. |
| `HarnessAgent` | separate package | See Part B.2. Not in the `ai` package at all — it lives in `@ai-sdk/harness`. |
| `totalOutputTokensIs` | does not exist upstream, any version | We already wrote it. It stays ours. |

Other v6→v7 renames upstream that we are already past or unaffected by: `needsApproval` →
`toolApproval`; `experimental_context` → `runtimeContext` + `toolsContext`;
`experimental_include` → `include`.

**Recommendation, for the author to decide:** upgrade `ai` to `7.0.173` as a separate
commit before the harness lands. The upgrade is mechanical (`system:` → `instructions:`,
context renames) and the harness is the only new code that would otherwise be written
against a version we are about to leave.

## A11. What the harness will use

| API | Where | Why |
|---|---|---|
| `generateText` | the loop | one call, many steps, `stopWhen` drives it |
| `tool()` | the tool set | Zod-validated arguments, typed results |
| `stepCountIs` | `stopWhen` | backstop for a model that never answers |
| `hasToolCall` | `stopWhen` | makes `submit` terminal |
| *(ours)* budget stop condition | `stopWhen` | the SDK has no money-based stop; `packages/codegen/src/agent.ts:426` already has one |
| `prepareStep` | context management | trim the history when it grows; the one lever on session length |
| `experimental_repairToolCall` | argument repair | a malformed tool call costs a whole step otherwise |
| `responseMessages` | session | the continuation primitive |
| `result.usage` | metering | aggregate across steps; feed `usageOf` |
| `maxOutputTokens` | per call | keep, but never as the round's budget |
| `providerOptions` | vendor flags | reasoning effort, via `AgentVendorView` |
| `toolApproval` | the test-change gate | a tool does not run until the callback says so; if it says no, the model gets the rejection and carries on. In `7.0.66`. |
| `experimental_sandbox` | *no* | we have no shell tool, so there is nothing to sandbox |
| `output` / `Output.object()` | **no** | breaks the tool loop (A8) |
| `streamText`, `useChat` | **no** | no streaming UI; a bundle is a file, not a transcript |
| `ToolLoopAgent` | *maybe* | `generateText` is enough unless `prepareCall` is needed |

---

# Part B — Alternatives to the Vercel AI SDK

## B1. What "alternative" could even mean

Most comparisons in this space are between frameworks. That is the wrong comparison for
us, because we do not want a framework — we want a loop we own. The real axes are:

1. **Who runs the loop** — us, or someone else's product?
2. **Which models can it drive** — one vendor, or many?
3. **How much of it do we have to read to change it** — Arthur is going to hand-edit this.

## B2. The candidates

### 1. Vercel AI SDK (`ai@7`) — what we use now

**Mechanism.** Primitives: `generateText`, `tool()`, stop conditions, agent classes.
Provider adapters per vendor.

**What it costs.** About 150 lines of our own loop on top.

**When it fails.** It is not a workflow engine — no durable resume, no checkpointing, no
schedules. If a generation must survive a deploy mid-run, the AI SDK does not give you
that; you build it or you take a framework.

### 2. `@ai-sdk/harness` and the harness family — **new, and not what it looks like**

This is the most relevant discovery in the research, and it is easy to misread.

`@ai-sdk/harness` (v1.0.184, Apache-2.0) exports `HarnessAgent`. The `vercel/ai`
monorepo also ships, as separate npm packages: `harness-claude-code`, `harness-codex`,
`harness-opencode`, `harness-cline`, `harness-cursor`, `harness-pi`,
`harness-deepagents`, `harness-github-copilot`, `harness-grok-build`, `harness-fx`,
`harness-acp`.

Read the upstream example and the shape is unambiguous:

```ts
const agent = new HarnessAgent({
  harness: claudeCode,        // ← someone else's harness
  model: 'claude-sonnet-4-5',
  instructions: '...',
  tools: { deploy: tool({ ... }) },
});
```

**It runs a third-party harness and bridges it into the AI SDK's result types.** It gives
you Claude Code's loop, or Codex's, or OpenCode's, with a session and a sandbox
interface. It is an *adapter*, not a loop you write.

**Why this is not our answer.** Two reasons, both structural:

- Every adapter in that family is a harness for *coding in a repository*: file tools,
  shell tools, search, a sandbox. Our agent must have **no shell** — that is the whole
  isolation argument in `docs/Architecture.md` ("Backend scripts are LLM-generated,
  running multi-tenant on our infra — that needs real isolation"). Adopting a coding
  harness imports a shell tool, and we would spend the design effort taking it back out.
- Adopting someone's harness makes the harness the product. We cannot read Claude Code's
  loop and edit it; we can only configure it.

**But it is worth reading for two reasons.** First, it fixes the vocabulary: upstream
now treats "harness" as a spec with a session model, a sandbox interface, and a bridge
protocol — and "our harness" now has a precise meaning we can be measured against.
Second, `harness-pi` exists, and earlier research in this repo found pi's loop to be the
cleanest injectable one of the bunch. If we wanted a *reference* loop to read rather than
adopt, that is where to look.

### 3. Mastra

**Mechanism.** A TypeScript framework: agents, workflows with branching and suspension,
memory, evals, MCP, a Studio dev UI. Apache-2.0. Built by the Gatsby team, now an
independent company. Uses the AI SDK as its model substrate in the common setup, and also
ships its own router over 40 providers.

**What it gives.** Durable-ish workflows, memory strategies, an eval harness, and a
development UI that shows what the agent did.

**What it costs.** A second dependency layer over the AI SDK, with its own abstractions
over tools and context. Every one of those abstractions is a place where our behaviour
is decided by someone else's code.

**When it fails.** Two ways. If we want to hand-edit the loop, Mastra is a wall. And the
eval/workflow layer is built for chat-and-memory products; our problem — a frozen test
file, a verification gate, a token budget that must not be exceeded — is not what it was
designed for.

### 4. OpenAI Agents SDK (`@openai/agents`)

**Mechanism.** TypeScript-first. An `Agent` object holds instructions, a model, tools,
and handoffs. `run()` drives the loop. Zod schemas for tool parameters and structured
output. Guardrails with tripwires at input and output boundaries. Built-in tracing and
sessions. MIT. Custom model implementations allowed, so a non-OpenAI model can be plugged
in.

**What it gives.** Handoffs (multi-agent), guardrails (a real primitive for the human
gate), typed context.

**What it costs.** The centre of gravity is OpenAI. Its guardrails and tracing are
OpenAI-shaped, and the features we actually need — the loop, the tools, the usage
accounting — are the parts that overlap with what the AI SDK already gives us.

**When it fails.** Our pricing is per-vendor (`docs/Business Model.md` marks up external
API costs, so the vendor is swappable), and our vendor is DeepSeek or MiniMax. We would
be running an OpenAI-shaped agent to talk to DeepSeek, to save the AI SDK's provider
adapters.

### 5. Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`)

**Mechanism.** Claude Code's loop as a library. TypeScript and Python at parity. MCP
tools, subagents, hooks (`PreToolUse`, `PostToolUse`), permissions, a bundled binary.

**What it gives.** A production-tested loop with real session and context management, and
a hook system that is a natural fit for a human gate.

**What it costs.** It is Claude-only. We price against DeepSeek and run MiniMax.

**When it fails.** Immediately, for us: the vendor constraint. Also the same one as the
harness adapters — it is a coding harness with file and shell tools, which is the
opposite of the narrow tool set we want.

### 6. LangChain.js / LangGraph.js

**Mechanism.** LangGraph is an explicit graph runtime: nodes, edges, state, checkpointing,
resume. The JavaScript port trails the Python one.

**What it gives.** Durable resumable execution, which nothing else here does well.

**What it costs.** The most abstraction of anything on this list. A generation pipeline
becomes a graph definition. LangSmith is the paid tier for tracing.

**When it fails.** Our loop is not a graph. A codegen run is a straight line with a gate
in the middle — Phase A, freeze, Phase B — and expressing that as a graph adds
indirection without adding capability. It also fails the "Arthur edits the code" test:
whoever wrote the graph wrote it.

### 7. LlamaIndex (TypeScript)

**Mechanism.** Built around retrieval. Documents, indexes, query engines, agents over
retrieval.

**What it gives.** Nothing we need. We are not doing RAG; the contract surface is
compiled TypeScript handed to the model, not retrieved from a corpus.

**When it fails.** Immediately — wrong problem.

### 8. Google ADK, Strands Agents, Cloudflare Agents SDK, Inngest AgentKit, TanStack AI

Listed for completeness, not evaluated in depth. ADK models execution as a framework-level
workflow across languages. Strands (AWS) is a model-driven loop with OpenTelemetry
tracing. Cloudflare's runs on Workers. Inngest AgentKit is durable step functions.
TanStack AI is a TS toolkit.

**Why none of them is the answer:** each either assumes a hosting target we do not have
(Workers, a graph runtime, a step-function scheduler) or is a general-purpose agent
framework where the framework's opinion is the product. We want an opinionated loop we
wrote.

### 9. eve (eve.dev)

**Mechanism.** Vercel's open-source durable-agent framework, built on the AI SDK. Agents
run as durable steps; channels, schedules, approvals, testing.

**What it gives.** Exactly the gap the AI SDK itself has: durable execution, approvals,
scheduling — with the same `tool()` shape, so nothing we wrote against the AI SDK changes.

**When it fails.** It is a hosted-or-self-hosted service with channels and schedules. A
generation runs for maybe two minutes; it does not need to survive a deploy, and it does
not need channels. Adopting it means adopting its storage.

### 10. Raw provider SDK plus our own loop

**Mechanism.** Call Anthropic's Messages API, OpenAI's SDK, or DeepSeek's REST directly.
Write the step loop, the tool-call plumbing, the usage accounting, the retries.

**What it costs.** Roughly 400–600 lines to do what `generateText` does, per vendor, and
every vendor's tool-call shape is different — Anthropic's `tool_use` blocks versus
OpenAI's `function_call` are not the same JSON.

**When it fails.** It fails the moment we add a second vendor, which the business model
requires. It also throws away `providerOptions`, which is how we pass reasoning effort
per vendor.

### 11. Pi

**Mechanism.** An injectable agent loop with a small surface; it powers Flue, and
`@ai-sdk/harness-pi` exists to bridge it.

**What it gives.** A loop small enough to read in an afternoon.

**When it fails.** It is not a general SDK: it is one harness with one opinion about how
the loop should behave. Adopting it means adopting that opinion, and reading it to be
sure of it is close to writing our own — at which point writing our own is the cheaper
route to the thing we actually want.

## B3. How the candidates score against our constraints

| | Multi-vendor | Narrow tools (no shell) | We edit the loop | Session + budget we control | Durable resume | Cost |
|---|---|---|---|---|---|---|
| **AI SDK + our loop** | yes | yes | yes | yes | no | ~150 lines ours |
| `@ai-sdk/harness` + a coding harness | yes | **no** (shell tools) | no | partly | some | high |
| Mastra | yes | yes | hard | partly | yes | high |
| OpenAI Agents SDK | via custom model | yes | partly | partly | no | medium |
| Claude Agent SDK | **no** | **no** | no | yes | no | high |
| LangGraph.js | yes | yes | hard | partly | yes | high |
| LlamaIndex TS | yes | yes | hard | no | no | high |
| Raw provider SDK | **per vendor** | yes | yes | yes | no | very high |
| Pi | yes | partly | no | partly | no | medium |

Two cells in that table are non-negotiable for this project and they rule out most of
the list:

- **"We edit the loop"** — Arthur is rebuilding this step by step and wants to be in the
  code. A framework that hides the loop behind its own abstractions fails this.
- **"Narrow tools (no shell)"** — the isolation argument in `docs/Architecture.md`.

That leaves the AI SDK, Mastra, and a raw provider SDK. The raw SDK loses on multi-vendor
support. Mastra survives on paper, which is why it gets a real look in the design draft
rather than being waved away.

## B4. Counter-arguments against our own plan

Stress-testing the choice, because the easy failure here is to build something because it
sounds like engineering.

**"We are rebuilding what the AI SDK already ships."** `packages/codegen/src/agent.ts` is
476 lines and roughly half of it is the SDK's job — tool translation, stop conditions,
result assembly. If the new harness ends up bigger than the file it replaces, the
rewrite failed. The test: the harness must be *smaller* and *clearer*, and the parts that
move must be the parts that were ours (budget control, the gate, the session) rather than
the parts that were the SDK's.

**"A hand-written loop will miss SDK fixes."** Provider quirks change — a vendor starts
rejecting a tool schema shape, or starts wrapping answers in fences. The AI SDK's adapters
absorb that. A hand-written loop that talks to vendors directly loses that. This is the
strongest argument for keeping the SDK as the substrate, and the reason the raw-SDK row
in the table is expensive rather than disqualified on principle.

**"The 40× token difference between harnesses might not apply to us."** The measurement
behind that number came from coding harnesses solving coding tasks with shell and file
tools. Our agent has neither. If most of the difference is the shell tool's output
bloating the context, then our narrow tool set may land at the cheap end regardless of
which loop we write — and the whole "owning the loop owns the cost" argument weakens. We
do not know this, and the way to know is to measure our own harness against one real
catalog goof.

**"Session-based may be the wrong call."** The repo's own measured finding is that a
repair round should be a *fresh* call, because carrying every wrong answer forward
costs context and conditions the model on its own mistakes. A session-based harness
inherits that cost by construction. The reconciliation — a session per phase, a fresh
call per repair round — is a design decision with a real cost either way, and it is
listed as an open question in the design draft rather than settled here.

---

# Part C — Open questions for the author

1. **Does `packages/harness` depend on `packages/codegen`, or does `contractSurface` move
   into the harness?** `contractSurface` lives in `packages/codegen/src/surface.ts:167`
   and compiles the SDK's types with `removeComments: false` — the doc comments ship to
   the model verbatim. The harness needs it to tell the model what the platform can do.
   Depending on codegen is the smaller change now; the reverse means moving `surface.ts`
   and breaking the 143 tests that depend on it.

2. **Upgrade `ai` from `7.0.66` to `7.0.173` before or after the harness lands?** The
   harness is the only new code that would be written against a version we are about to
   leave, and `toolCallConcurrency` and `onStepError` are both things the harness wants.

3. **What does "session-based" mean here, given the repair-round finding?** A session per
   phase with a fresh call per repair round is one reading; one conversation for the whole
   generation is another. The first is consistent with the repo's measured finding; the
   second is what "the model can see what it already tried" implies.

4. **What replaces `lookup`?** The existing tool set is `lookup` and `edit_file`. The
   checkpoint's plan said `read_surface`, `edit_file`, `run_tests`, `submit` — but
   `read_surface` is a guess at the name, and the real question is whether the harness
   reads the SDK surface as one bulk document or looks things up on demand. Bulk is one
   large cached prefix; on-demand is a few small calls. That is a cost decision with a
   measurable answer.
