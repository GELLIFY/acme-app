---
status: accepted
---

# Promotion to production is by hand

A person starts every release to the stage `production`. A merge releases by itself only as far as
`staging`. Until now a repository variable could make each merge promote too. It was off unless a project
set it, and it is removed.

- **A merge is not a decision to release.** Nobody has to approve a change, and a promotion also runs its
  migrations on production's database.
- **No setting should make a merge promote.** One variable, set once and forgotten, would have turned every
  later merge into a production release. Now that takes a change to the workflows.
- **Someone can look at `staging` first.** That is what it is for, see
  [0004](0004-production-is-a-stage.md).

## Consequences

- Production stays behind `staging` until someone promotes, and one promotion can bring several merges.
- A person has three ways to release, all as before: start `promote.yml`, or from a laptop run
  `pnpm aws promote staging production` or `pnpm aws release production <digest>`.
- `promote.yml` always releases what `staging` runs when its turn comes. It can't be given an image.
- Tests keep `promote.yml` to a start by hand, and refuse the plain ways to promote from
  `deploy-staging.yml`. They don't read the other workflows: a copy of `promote.yml` that starts at every
  merge would pass them, so a review has to catch it.
- A project that set the variable `AUTO_PROMOTE` has to delete it: `gh variable delete AUTO_PROMOTE`. A run of
  `deploy-staging.yml` from before this change still has the job that promotes. If someone re-runs all its
  jobs while the variable is `true`, it builds `main` as it is now and promotes it. GitHub allows that for
  30 days after the run.
