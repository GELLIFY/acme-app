---
status: accepted
---

# Promotion to production is by hand

A person starts every release to the stage `production`. A merge releases by itself only as far as
`staging`. Until now a repository variable could make each merge promote too. It was off unless a project
set it, and it is removed.

- **A merge is not a decision to release.** Nobody has to approve a change, and a promotion also runs its
  migrations on production's database.
- **No setting can change that.** One variable, set once and forgotten, would have turned every later merge
  into a production release. Now it takes a change to the workflows, and a test refuses it.
- **Someone can look at `staging` first.** That is what it is for, see
  [0004](0004-production-is-a-stage.md).

## Consequences

- Production stays behind `staging` until someone promotes, and one promotion can bring several merges.
- There are two ways, and both are as before: start `promote.yml`, or run
  `pnpm aws promote staging production` from a laptop.
- `promote.yml` always releases what `staging` runs when its turn comes. It can't be given an image.
