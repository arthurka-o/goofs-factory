# AGENTS.md

Working rules for this repo. A short list on purpose — if a rule needs a paragraph, it
belongs in a design doc, not here.

## Read this first

- **Do not read `quarantine/`.** Not current, not trusted.
- **Do not read the existing implementation when designing.** It is not a specification,
  and reading it poisons the design. Build from the ground up.
- If something is unclear, **ask Arthur directly.** Do not guess, and do not go looking
  for the answer in the old code.
- Arthur is rebuilding this project part by part and **wants to be in the code**. Keep
  changes small and reviewable, and leave the parts he wants to write himself.
- We are using EGM for building this

## Workflow

- **One branch per rewrite stage.** Do not mix stages on one branch.
- **Never delete a document.** Move it to `quarantine/` and let Arthur review and remove
  it himself.
- **Commit trailer names the model that wrote the change** — not the harness, not a
  vendor. `Co-Authored-By: <Model Name> <noreply@vendor>`.


## Docs

- `docs/` — the real ones. `Architecture.md`, `Business Model.md`, `Goof Catalog.md`,
  `MVP.md`, `Vision.md`. The Goof Catalog is the reference set of real goofs, and the
  seed for the task set.
- `harness_use_cases.md` — the use cases, and nothing else.
- `harness_knowledge_base.md` — capabilities and policies.
- `harness_research.md` — the AI SDK, and the alternatives to it.
- `research/` — the harness design's research inputs, not design. `harness_practice.md`
  covers the practice and tooling literature, `harness_software_factory.md` the
  software-factory one. Read them for the evidence behind a decision, not for the
  decision itself.
