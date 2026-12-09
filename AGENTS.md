# Rules

1. **This repository is not deployed.** There are no real users and no real data. Anything that
   exists only for backward compatibility — a legacy route, a migration path, a compatibility
   shim, a comment explaining that some old overlay still points here — is dead weight. Delete
   it, along with the tests and comments that exist only to serve it. Do not add a deprecation
   path, a fallback, or a data migration for something that has never run in production.

2. **A comment block is two lines and 200 characters, at most.** `@goofs/no-long-comments`
   enforces it: a block over either limit fails `pnpm lint`. A block that has to stay long carries
   `// eslint-disable-next-line @goofs/no-long-comments` above it and says why.

3. **A comment says only what the code cannot.** Keep the reason for a choice, a constraint from
   outside this file, a consequence a reader would otherwise miss, or a trap. Delete a comment
   that names the function, restates the condition, or narrates the next line. Read the code with
   the comment covered: if nothing is lost, the comment was a second copy of the code.
