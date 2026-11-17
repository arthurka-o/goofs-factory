# AGENTS.md — the harness

Rules for work on the harness. The repo-wide rules are in the root `AGENTS.md`; these
are the ones that only apply here.

## Read this first

- **Do not read `quarantine/`.** Not current, not trusted.
- **Do not read the existing implementation when designing.** It is not a specification,
  and reading it poisons the design. Build from the ground up.
- If something is unclear, **ask Arthur directly.** Do not guess, and do not go looking
  for the answer in the old code.
- Arthur is rebuilding this project part by part and **wants to be in the code**. Keep
  changes small and reviewable, and leave the parts he wants to write himself.

## Shape

- Built on the **Vercel AI SDK** (`ai@7`). We write the loop.
- **The model gets no filesystem and no shell.** Our own tools only.
- **Focused on what this project needs.** Not a framework.

## Rules that came out of the design so far

- **Capabilities come from the code. Policies come from a global prompt.**
- **OBS: browser source by default.** If it can be done with the browser source only, do
  it that way. Do not touch OBS for text or images.
- **The streamer can never edit the design document.** Read-only. Corrections go through
  the chat.
- **UI is a chat window plus an artifacts column**, like ChatGPT and Claude. Nobody
  should need a lesson to use it.
- **Users are not engineers.** "Problems", "Goals", "Critical User Journeys" mean nothing
  to a streamer. Dumb it down.
- **Never give a model a slot for uncertainty.** It fills the slot with confabulation.
- **The design document has two versions**: short for the streamer to approve, detailed
  for the next model. The short one is a preview — the full document is readable and
  change-requestable.
- **The document is a versioned artifact** — the model writes a new version when it has
  one, rather than the document being regenerated every turn. Regenerate it once more at
  the end, before approval.
- **The section list is data, not a schema.** Sections can be added and removed.
- **Tests run against stubs.** The model cannot call any API, so every integration is
  faked and the tests are written on top of the fakes. The tests must never touch the
  network or a credential.
- **The Goof Catalog is the reference set** — real goofs, with the mechanics of what they
  did. It is the seed for the task set.

## Docs

- `../../harness_use_cases.md` — the use cases, and nothing else.
- `../../harness_knowledge_base.md` — capabilities and policies.
- `../../harness_research.md` — the AI SDK, and the alternatives to it.
