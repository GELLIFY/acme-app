# AGENTS.md

Starting point for GELLIFY products. **Replace this paragraph** with what the product does and
who uses it, and add your own rules below as you need them.

## Docs

- Running the app, worktrees, cloud sessions: `docs/agents/build.md`
- Schema, migrations, seed: `docs/agents/database.md`
- Tests: `docs/agents/testing.md`
- Previews, production, rollback, secrets, logs: `docs/agents/aws.md`
- Landing a change, the merge queue: `docs/agents/landing.md`
- From a request to `main` with agents (`researcher`, `/formalize`, `/deliver`):
  `docs/agents/delivering.md`
- How the delivery goes, in numbers: `docs/agents/measures.md`
- Past decisions: `docs/adr/`. Product terms: `GLOSSARY.md`, once the team creates it.

## Code

- Business logic goes in `src/server/domains/<name>`. REST routes only check the input and call it.
- The browser reaches the server only through the API. Lint and the build refuse other imports.
  The folders are in `docs/agents/build.md`.
- Queries on user data filter by `userId`. Nothing else keeps users out of each other's data.
- REST routes mounted before `protectedMiddleware` are public.
- UI text goes in every file in `src/shared/locales`.
- New environment variables go in both `src/env.ts` and `.env.example`.

## Finishing a change

- Run `pnpm check`, the same checks as CI. If the app behaves differently, also follow the
  `verify` skill, because the checks don't open the app.
- After committing and before pushing code, run the built-in `/code-review` and fix what holds
  up. It skips new files that aren't in git yet. One round is enough, and docs or small fixes
  don't need it.
- Keep changes to the checks and to the product in separate pull requests, or `Gate guard` fails.
  `.github/workflows/gate-guard.yml` lists what counts as a check, such as `scripts/land.sh` and its
  test. The `*.test.ts(x)` files it doesn't list, outside `src/routes`, and documentation go with
  either.
- On someone's machine, commit and push only when asked. In a cloud session, commit and push
  the session's branch when done, unless told not to: unpushed work is lost with the machine.
- Open a pull request only when asked, and land it only when asked. Nobody approves it: the
  required checks decide. Land it with `pnpm land <number>`, which puts it in the merge queue.
  Never merge it another way. If `pnpm land` says the queue is off, stop and say so: then a person
  merges it, see `docs/agents/landing.md`.
- Use [Conventional Commits](https://www.conventionalcommits.org).
- If a permission rule refuses a command, say what you needed instead of working around it.

## Skills

- Planning, TDD and code review: the `mattpocock-skills` plugin, if it is available.
- UI and libraries: `.agents/skills/`. Update with `pnpm dlx skills update -p`, not by hand.

<!-- intent-skills:start -->

- TanStack: run `pnpm dlx @tanstack/intent@0.5.7 list` for guides that match the
  installed version, then `load <package>#<skill>`.

<!-- intent-skills:end -->
