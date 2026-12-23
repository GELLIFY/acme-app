# Review instructions

The worst bug here is one that shows or changes another user's data. That is always Important.

## Always check

- Queries on user data filter by the signed-in user.
- New REST and tRPC routes require a login, unless the pull request says why they are public.
- Migrations keep existing data, and the previous version of the app still works with them.
- Secrets and personal data stay out of logs, error messages and the browser.

## How to report

- Give the file and line that prove each claim.
- If a bug is part of a pattern, list every place it appears.
- Style and naming are a Nit. Report at most five.
- Skip lockfiles, `src/components/ui`, `src/server/db/migrations/meta`, and what CI already checks.
