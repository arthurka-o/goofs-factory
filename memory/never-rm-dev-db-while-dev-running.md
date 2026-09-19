`data/goofs.db` holds work that nothing on disk can rebuild — generated goof definitions,
versions, instances, and the `goof_usage_events` history (was ~1000 rows on 2026-08-31). Only
the two contract goofs reseed from `goofs/`. See [predeployment-breaking-changes-free](predeployment-breaking-changes-free.md):
"breaking changes are free" is a licence to change *shapes*, not to delete the database.

**Never `rm data/goofs.db` to test "migrations apply from scratch."** Verify migrations against
a throwaway path instead: `createDb('/tmp/whatever.db')` applies the full chain and you can
inspect `PRAGMA table_info` there.

**Why:** on 2026-08-31 I ran `rm -f data/goofs.db` mid-task while the user's `pnpm dev` was
running. It cost ~15 min of recovery and left stale processes needing a restart.

**How to apply:** if it already happened and `pnpm dev` is still up, the DB is recoverable —
the runtime and next-server hold the unlinked inode open. `ls -la /proc/<pid>/fd/ | grep
goofs.db`, `cat /proc/<pid>/fd/<n> > recovered.db` for the main db (+ `-wal`, `-shm`), then
open with better-sqlite3, `pragma wal_checkpoint(TRUNCATE)`, `.backup()` to a clean single
file, `integrity_check`, and copy that over `data/goofs.db` (nothing holds the *current*
on-disk file — the live procs all hold deleted inodes). Then the user must restart `pnpm dev`.
