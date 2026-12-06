# Rules

1. **This repository is not deployed.** There are no real users and no real data. Anything that
   exists only for backward compatibility — a legacy route, a migration path, a compatibility
   shim, a comment explaining that some old overlay still points here — is dead weight. Delete
   it, along with the tests and comments that exist only to serve it. Do not add a deprecation
   path, a fallback, or a data migration for something that has never run in production.

Before changing code, read `WORKMAP.md`. It maps what has already been examined, what was
deliberately left alone, and what nobody has looked at yet. It is temporary, and it is deleted
when the rework is finished.
