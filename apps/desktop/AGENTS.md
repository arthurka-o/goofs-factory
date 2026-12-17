# Desktop app

- Keep the native window free of database, VM and blocking network work; run those on background tasks.
- Route every outward call through the capability gate; a grant is explicit per goof and digest.
- Spawn the sidecar per job with a stripped environment, a scratch directory and a process-tree kill.
- Keep durable state as host JSON; keep snapshots same-build and out of `.goof` packages.
- Verify a change with an e2e flow in `e2e/flows/` or a scenario under `scenarios/`.
- Points at: `docs/Desktop Plan.md` (shape), `docs/Implementation Contracts.md` (interfaces),
  `apps/desktop/ARCHITECTURE.md` (module APIs).
