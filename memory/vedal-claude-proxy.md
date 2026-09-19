`claude-proxy` on the Raspberry Pi (`vedal.local`, 192.168.0.101) exposes an OpenAI-shaped
`/v1` API on **127.0.0.1:3456** — localhost-bound, so it needs
`ssh -N -L 3456:127.0.0.1:3456 arthur@vedal.local` to reach from the dev box. It serves
`claude-opus-4`, `claude-sonnet-4`, `claude-haiku-4` and requires **no auth**.

Behind the façade is a **full Claude Code agent session**, not a model: Bash, Edit, Write,
Agent, MCP, and 12 Reachy robot-control tools, with its own system prompt. Verified by asking
it to run `uname -a` — it executed on the Pi and returned real output.

Probed 2026-08-23 and **not usable for `@goofs/llm` or the M6 pipeline**:

- `response_format: json_schema` is silently ignored — prose comes back with HTTP 200, so
  `generateObject` cannot work, and that is the call the whole codegen pipeline runs on.
- `tools` is silently ignored; it substitutes its own.
- `prompt_tokens` is hardcoded to 10 regardless of prompt size, and `completion_tokens` is
  implausible too — metering through it would be fiction.
- Being an agent, it asks clarifying questions instead of answering, which stalls a repair loop.

Prompt-injected JSON does work (fenced, which `stripFence` already handles).

**The reason not to wire it in is safety, not just compatibility.** M6 embeds a streamer's
free-text description into every prompt, so pointing the pipeline at an unauthenticated agent
with shell access turns a goof description into remote code execution on the Pi. Keep it
tunnel-only; never bind it to `0.0.0.0`. Arthur uses it for ad-hoc testing, never for prod —
see [predeployment-breaking-changes-free](predeployment-breaking-changes-free.md) for the general stance on real credentials and
real spend.
