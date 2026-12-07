# Rules

1. **This repository is not deployed.** There are no real users and no real data. Anything that
   exists only for backward compatibility — a legacy route, a migration path, a compatibility
   shim, a comment explaining that some old overlay still points here — is dead weight. Delete
   it, along with the tests and comments that exist only to serve it. Do not add a deprecation
   path, a fallback, or a data migration for something that has never run in production.

2. **A comment block is two lines and 200 characters, at most.** `@goofs/no-long-comments`
   enforces it: a block over either limit fails `pnpm lint`. Say what the code cannot say and
   drop the rest — the code already says what it does. A block that has to stay long carries
   `// eslint-disable-next-line @goofs/no-long-comments` above it and says why.
