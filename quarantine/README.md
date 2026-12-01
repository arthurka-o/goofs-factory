# quarantine/

Everything in this folder was **moved, not deleted**. Nothing here was ever checked against the
code, and most of it was written by an LLM Arthur does not read. It is kept so that deleting it
loses no information, and it is kept in one place so that no agent reads it by accident.

**Do not read this folder as if it described the current state of anything.** The decisions in
these documents were never verified against the code, several of them are wrong, and the status
reports contradict each other. Where a doc here disagrees with the code, the code is right and
the doc is noise.

Arthur reviews this folder manually and deletes what he wants gone.

## What is here

| Path | What it was |
|---|---|
| `repo-README.md` | the repo's root `README.md` — how the project was described |
| `repo-CLAUDE.md` | the repo's root `CLAUDE.md` — working rules for agents in this tree |
| `repo-AGENTS.md` | the repo's root `AGENTS.md` — the index that loaded `memory/` |
| `memory/` | 26 files: working rules mixed with notes about what the code currently does |
| `measurements/` | the benchmark batteries, their run directories, and the logs they produced |
| `STATUS.md`, `Beta.md`, `Decisions.md`, `Implementation Plan.md` | status reports and plans |
| `Goof Creation Flow.md`, `The Generation Prompt.md`, `Platforms.md`, `Rehearsal.md` | design docs for flows and subsystems |
| `Contract Dry-Run.md`, `Overlay Effects (research).md`, `Future Work.md` | research and backlog |
| `Architecture-Experiment.md`, `concepts_brief.md`, `spec_from_vision.md` | the two-architect experiment and its inputs |
| `Finding-*.md` | four measured findings (isolation gap, RAM at scale, sandbox scale, TS in WASM) |
| `Sessions/`, `archive/` | session notes and drafts |
| `refactor-graph.html` | a dependency graph, generated once |
| `goofs-readme.md`, `test-browser-readme.md` | per-package READMEs |
| `harness-architecture/` | a first cut at the harness, as TypeScript — the five phases, the artifacts, the tools |

## What replaced them

- `docs/` — the five documents that survived: `Architecture.md`, `Business Model.md`,
  `Goof Catalog.md`, `MVP.md`, `Vision.md`.
- The root `README.md`, `CLAUDE.md` and `AGENTS.md` are **not** being restored in their old
  form. They are being written from scratch against the rewritten code.
- `memory/` is gone as a concept. Rules that still hold belong in the code or in the new
  `AGENTS.md`; the notes about what the code currently does do not survive a rewrite at all.

## How to read this

Don't. If a question about the past comes up — *why was this built this way*, *what did the
benchmark actually measure* — find the specific file here and read that one file. The folder as
a whole is context that will mislead an agent, which is the whole reason it exists.
