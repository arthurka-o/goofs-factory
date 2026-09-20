# Prompt engineering / context engineering — research takeaways

Notes from web research during the codegen-prompt v2 work. Read alongside
`docs/Generation Prompt v2.md` (which applies these to our system), not in
isolation.

## Sources, ordered by where to read first

1. **Anthropic — "Effective context engineering for AI agents"** (29 Sep 2025).
   The canonical position from the people who train Claude. Three things I'd
   say to a future me who's about to inline a giant system prompt:
   - *"Find the smallest set of high-signal tokens that maximises the desired
     outcome."*
   - *"Every new token introduced depletes this budget by some amount"* —
     attention degradation is gradual across all models, not a hard cliff.
   - Tools (i.e. capability surfaces) should be "minimal viable" and
     self-contained. Bloated tool sets lose the model.

2. **Vercel AI SDK agent docs** (`ai-sdk.dev/docs/agents/...`, `.../loop-control`,
   `.../building-agents`). Confirming that off-the-shelf loops (`ToolLoopAgent`)
   plus parallel tool execution plus lifecycle hooks exist; the only work for us
   is wiring (see `memory/ai-sdk-agent-loop.md`).

3. **Mem0 "Context Engineering AI Agents" guide** — useful for the distinction
   between *prompt engineering* (single-prompt craft) and *context engineering*
   (the system that decides what tokens reach the model). Same point, different
   angle.

4. **Mem0 "Context Engineering in LLM-Based Agents"** — enumerates the failure
   modes (*context poisoning, distraction, confusion, clash*) that motivate
   attention-budget awareness. Worth re-reading when a future "why is the model
   ignoring part of the prompt?" question comes up.

5. **Codex-rs source references** (cited in OpenAI community thread) — the
   production reference for context budget tracking: history truncation,
   per-route token caps, sliding-window defaults, compaction triggers. Real-
   world evidence that *budget monitoring* belongs at the agent layer, not in
   each call site.

## Concrete points worth carrying forward

- **Default to parallel tool execution.** Models want to plan once and read
  many. Batch tool calls in a single step rather than serialising. `ai@7`'s
  `ToolLoopAgent` does this by default.
- **Bounded loops.** `isStepCount(n)` and friends; never `isLoopFinished()`
  without an outer cap.
- **Lifecycle events.** Every well-designed agent hook gets
  `onStepStart` / `onStepEnd` / `onToolExecutionStart` / `onToolExecutionEnd` /
  `onEnd`. Same shape that Claude Code and Codex expose. If we want visibility
  into model behaviour, those hooks are *the* seam.
- **Compact, don't truncate.** When input grows past a budget, **summarise
  earlier turns** rather than dropping the most recent ones. Anthropic's
  recipe: maximise recall first, then iterate on precision.
- **Stop conditions beat code branching.** `hasToolCall("done")` is cleaner
  than `if (step > 6 && ...) break;`.
- **Tools ≠ source of truth.** Tools are derived. The drift-resistance argument
  that `surface.ts` makes about the inline surface applies to the agent's tool
  surface too: register each member from the actual SDK, don't hand-curate.

## Things explicitly *not* in this set

- Benchmarking data for a specific vendor. Most articles cite Claude / GPT
  numbers; vendor behaviour differs.
- Anything about prompt-injection or safety. Out of scope for our codegen call.
- Streaming-output specifics (we don't stream today; not a current decision).

## Where this knowledge breaks down

- Anthropic is the most-published position. OpenAI and DeepSeek have *less* public
  writing on the same topic but the same general direction.
- The "minimal viable tools" framing assumes the agent is the user-facing
  product; we are the platform's *internal* prompt author, so the framing
  applies with the constraint that "non-powerful tools in the prompt = model
  hallucinates the gap". We saw this with the original
  `answered outside the requested schema` failure mode on MiniMax.
