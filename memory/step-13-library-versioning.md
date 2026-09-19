Built 2026-09-01 in one pass (migration `0012`). Full narrative in `docs/STATUS.md` ("Step 13
and the library"), `docs/Goof Creation Flow.md` (steps 13–14), `docs/Decisions.md` (new index
rows). Not yet run against a real vendor — `revise-web <instanceId> "<feedback>"` is the
headless driver; a real run belongs in `measurements/`.

**Decisions Arthur made (don't relitigate):**
- Step 13 **repairs, does not regenerate** — `reviseBundle` starts from the running files, "leave
  everything else alone"; five sentences don't pin a bundle. Rounds 2+ are ordinary `repairBundle`.
- **No version tree.** Linear `version` counter + `basis`/`parentVersion` metadata (a DAG without a
  tree). Genuine divergence = "fork to a new definition", not a branch.
- Version switch resets goof state **only when `state.ts` changed** (streamer consents); settings on
  the instance row always survive.
- Library seed = the 3 contract goofs. Moving a generated goof into the permanent library is still a
  manual `goofs/` + `CONTRACT_GOOFS` edit; the library query is a plain `visibility='library'` filter
  so a future "promote" flip is one line. **Arthur will ask for goof→permanent-library moves later.**
- Library install is **one-per-definition** (`installedInstanceId` on the summary; card shows "Open";
  `installFromLibrary` idempotent). Added in a follow-up after the first pass.
- **Deleting an installed goof** (`DELETE /api/instances/:id`, `deleteInstance`/`deleteImpact` in
  `library.ts`, `GoofManager.forget`): drops the instance (+ state cascade); a *private* definition
  with no instance left is deleted too (versions cascade, `generation_runs.definition_id` nulled so
  spend survives); a *library* definition stays. UI: a single **"Customize" button** in the "Your
  goofs" header (`_home/YourGoofs.tsx`, client) toggles a customize state for the whole grid; in
  that state each `GoofCard` shows a corner delete badge → confirm panel. Plain confirm for a
  library goof, type-the-goof-name for a custom one. Customize state is where future
  manage-not-operate actions (reorder/rename/duplicate) go. Arthur pushed back twice on making this
  a per-card menu — he wants ONE section-level mode toggle.

**Where the code is:** `packages/codegen/src/{revise,changelog}.ts` + `reviseTests` in `tests.ts` +
`reviseGoof` in `pipeline.ts`; `apps/runtime/src/goof/library.ts` (list/install/fork/listVersions),
`GoofManager.repin`, `GenerationJobs.startRevision`, `storeGoofVersion` (split from `storeGoofBundle`);
web `_home/LibraryView.tsx`, `control/[instanceId]/VersionsAndChanges.tsx`, `/api/library/*` +
`/api/instances/[id]/{versions,revise,version,fork}`.

Related: [iteration-is-the-main-path](iteration-is-the-main-path.md), [dashboard-mocked-sections](dashboard-mocked-sections.md), [drafted-sentence-capability-check-deferred](drafted-sentence-capability-check-deferred.md).
