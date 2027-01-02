---
status: accepted
---

# Production is a stage

There is one production, the stage `production`. It runs the container image that `staging` runs, on
Lambda, with its own Aurora PostgreSQL database. It replaces the production of
[0003](0003-aws.md), a zip on Lambda with an Aurora DSQL database, released by hand from `main`.

- **Production gets what was tried.** A promotion releases the same image by its digest, and builds
  nothing. Before, each release was a new build that had run nowhere.
- **The database is Postgres**, as on a laptop and in the tests.
- **The same image runs anywhere.** Only the stage's stack and the release are made for AWS.
- **Each stage has its own stack**, so a change to the previews can't touch production.
- **Previews stay as they are.** They are ready in seconds and cost nothing while idle.

## Consequences

- Previews and stages differ: a preview runs another build, on DSQL. What works there can still fail on
  `staging`, which comes before production for that reason.
- After a pause the first request waits for the database, 17 seconds when we measured it.
- A person goes back from a laptop, with `pnpm aws back production`. No workflow does it.
- Passkeys belong to an address. Choose production's domain before real users register them.
