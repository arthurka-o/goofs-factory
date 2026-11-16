As of 2026-08-20 the project runs only on Arthur's laptop: not deployed, not on GitHub, no
users, no streamers, no data worth preserving. Arthur said he will state explicitly when it
moves to staging or production; until that sentence is said, assume this still holds.

**Why:** several places in `docs/Implementation Plan.md` and `docs/Build Notes.md` reason about
changes being expensive once code is generated, stored, or live — the "point of no return"
framing around M6. That reasoning is correct but does not bind yet, and designing around a
compatibility constraint that does not exist produces worse code.

**How to apply:** prefer the correct change over the compatible one. Take goof-facing
`GoofContext` changes, schema migrations, and cross-package renames outright rather than
layering shims. The one caveat: `.env` holds real credentials against real accounts and TTS/LLM
calls cost real money — free to break is not free to spend. Recorded in the docs under
"Deployment status: none, and what that buys us". Related: [platform-provider abstractions](../../docs/Platforms.md).

**Update 2026-08-31: the DB is no longer freely wipeable.** As of the first generated goof,
`data/goofs.db` holds definitions, versions, instances and `goof_usage_events` that
`seedContractGoofs` cannot rebuild (it only reseeds the contract goofs). STATUS calls this out.
A wipe now destroys work — see [never-rm-dev-db-while-dev-running](never-rm-dev-db-while-dev-running.md). *Shape* changes to the
schema are still free; deleting the file is not.
