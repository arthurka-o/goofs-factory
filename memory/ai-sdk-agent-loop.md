# AI SDK agent loop is already here

`packages/llm/package.json` depends on `ai@^7.0.66` (currently `7.0.66`). v7 ships
`ToolLoopAgent` / `Experimental_Agent` with `stopWhen`, `prepareStep`,
lifecycle callbacks (`onStepStart`, `onStepEnd`, `onToolExecutionStart`,
`onToolExecutionEnd`, `onEnd`), plus parallel tool execution by default. `Output`
namespace (imported as `output` from the SDK) has `Output.object({ schema })`
which composes structured output with a tool loop in one call.

The full agent framework is already in the tree. **Do not propose building an
agent loop, a parallel-execution layer, a step counter, or a tool registry from
scratch.** Routing the SDK into our `LlmProvider` shape and forwarding lifecycle
events to `runtime_events` is the only engineering work — see
`docs/Generation Prompt v2.md`.
