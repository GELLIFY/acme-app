# AGENTS.md

Starting point for GELLIFY products. **Replace this paragraph** with what the product does and
who uses it, and add your own rules below as you need them.

## Docs

- Running the app, worktrees, cloud sessions: `docs/agents/build.md`
- Schema, migrations, seed: `docs/agents/database.md`
- Tests: `docs/agents/testing.md`
- Past decisions: `docs/adr/`. Product terms: `GLOSSARY.md`, once the team creates it.

## Code

- Business logic goes in `src/server/domains/<name>`, because the tRPC and REST APIs share it.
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
- On someone's machine, commit and push only when asked. In a cloud session, commit and push
  the session's branch when done, unless told not to: unpushed work is lost with the machine.
- Open a pull request only when asked. A person merges it.
- Use [Conventional Commits](https://www.conventionalcommits.org).
- If a permission rule refuses a command, say what you needed instead of working around it.

## Skills

- Planning, TDD and code review: the `mattpocock-skills` plugin, if it is available.
- UI and libraries: `.agents/skills/`. Update with `pnpm dlx skills update -p`, not by hand.

<!-- intent-skills:start -->

- tRPC and TanStack: run `pnpm dlx @tanstack/intent@0.5.7 list` for guides that match the
  installed version, then `load <package>#<skill>`.

<!-- intent-skills:end -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
