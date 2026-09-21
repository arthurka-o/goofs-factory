# AI SDK agent loop is already here

`packages/codegen/package.json` and `packages/llm/package.json` both depend on
`ai@^7.0.66` (currently `7.0.66`). v7 ships `ToolLoopAgent` / `Experimental_Agent`
with `stopWhen`, `prepareStep`, lifecycle callbacks (`onStepStart`,
`onStepEnd`, `onToolExecutionStart`, `onToolExecutionEnd`, `onEnd`), plus
parallel tool execution by default. `Output` namespace (imported as `output`
from the SDK) has `Output.object({ schema })` which composes structured output
with a tool loop in one call. `tool()` and `stepCountIs` are top-level
exports; `ProviderOptions` is re-exported only from `@ai-sdk/provider-utils`,
not from `ai`, so callers working above `ai` re-declare their own shape.

The full agent framework is already in the tree. **Do not propose building an
agent loop, a parallel-execution layer, a step counter, or a tool registry
from scratch.** Routing the SDK into our `LlmProvider` shape and forwarding
lifecycle events to `runtime_events` is the only engineering work — see
`docs/The Generation Prompt.md`.

## The shape we landed on (Phase C, 2026-09-21)

`LlmProvider` gains two optional fields, populated on every real-vendor
provider in `vendor.ts`:

- `agentModel: LanguageModel` — the SDK-native model the agent loop calls.
  Fixture providers leave this unset, which makes `runAgent` throw rather than
  silently call a non-existent model.
- `agentView: AgentVendorView` — `vendorName`, `modelId`,
  `schemaLeadsTheRequest`, `reasoningDefault?`, `reasoningOptions(effort)`.
  The agent reads this instead of re-implementing the vendor split.

`agent.ts:runAgent` is the v2 entry point. It takes `LlmProvider` (not `model`
+ `vendor` separately), reads `agentModel` + `agentView`, and calls
`aiGenerateText({ tools, stopWhen: stepCountIs(8), output, ... })`. The output
mode is `Output.object({ schema })` on `schemaLeadsTheRequest: false` vendors
(Anthropic, OpenAI) and `Output.json()` (raw text + manual parse + validate)
on the schemaLeadsTheRequest vendors (DeepSeek, MiniMax) — the same split the
v1 dispatcher uses.

`tools.ts:codegenTools` is the three-tool registry (`get_member`,
`get_type`, `get_overlay_primitive`) the agent exposes. Each tool's `execute`
returns JSDoc + declaration text the model reads on the next turn. The AST
walker descends through `InterfaceDeclaration` and `TypeLiteralNode` shapes,
handles `TypeReferenceNode`, `ConditionalTypeNode`, and inline type literals
(so `chat.onMessage`, `twitch.viewers`, `twitch.events.onSubscribe` all
resolve). Tools are documented with terse one-line descriptions because
every description is paid for on every call.

`LlmProvider.generateObject({ tools })` is no longer wired — it throws with a
message naming `@goofs/codegen`'s `runAgent`. The v2 path goes through
`runAgent` directly, taking an `LlmProvider`. Pipeline call sites
(`writeTests`, `generateBundle`, `repairBundle`, `reviseBundle`, `reviseTests`)
accept `tools?: CodegenTool[]` + `onToolEvent?` and route to `runAgent` when
`tools.length > 0`, falling back to `provider.generateObject` otherwise. So v1
callers see no behaviour change; v2 callers opt in by passing tools.

## Vendor quirks live on `VendorSpec`, not as `provider.name ===` branches

When a vendor's reasoning mode breaks parseable JSON (MiniMax today), set
`jsonSafeReasoning: "none"` on the vendor's `VendorSpec`. That surfaces on
`AgentVendorView.reasoningDefault`, and both `agent.ts:runAgent` and
`tests.ts:defaultTestsReasoning` read through it. Adding a second such vendor
is **one line** in `vendor.ts:VENDORS`, not a new branch in every caller. The
old shape (`provider.name === "minimax"` checks in two files) was a smell —
encountering the second such vendor, a model would have copied the pattern
into two more files; now the rule is at registration time.
