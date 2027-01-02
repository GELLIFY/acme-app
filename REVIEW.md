# Review instructions

The worst bug here is one that shows or changes another user's data. That is always Important.

## Always check

- Queries on user data filter by the signed-in user.
- New API routes require a login, unless the pull request says why they are public.
- Migrations keep existing data, and the last release still works with them. A release can carry
  several merges, so the last merge is not enough.
- Secrets and personal data stay out of logs, error messages and the browser.
- A new test fails for something that no other test catches. A test named `Rule: ` changes its
  sentence or goes away only if the issue says so.

## How to report

- Give the file and line that prove each claim.
- If a bug is part of a pattern, list every place it appears.
- Style and naming are a Nit. Report at most five.
- Skip lockfiles, `src/components/ui`, `src/server/db/migrations/meta`, and what CI already checks.
