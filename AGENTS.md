# AGENTS.md

## Project overview

Acme App is a Next.js 16 full-stack app built with TypeScript, tRPC, Hono, Drizzle, Better Auth and Shadcn.

## Essentials

- Package manager: pnpm (scripts in package.json)
- For setup, dev server, build, and local URLs, read `docs/agents/build.md`.
- For database schema, Drizzle migrations, and seed data, read `docs/agents/database.md`.
- For unit, integration, and UI unit testing, read `docs/agents/testing.md`.
- For domain language and decisions, read `GLOSSARY.md` and relevant ADRs in `docs/adr/`.

## Agent skills

- Development workflow (specs, tickets, TDD, code review): the `mattpocock-skills` plugin, enabled for this repo in `.claude/settings.json`. If unsure which skill fits, use `/ask-matt`.
- UI and library skills live in `.agents/skills/`, linked from `.claude/skills/` and pinned in `skills-lock.json`. Update them with `pnpm dlx skills update -p`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

<!-- intent-skills:start -->
## Skill Loading

Before substantial work:
- Skill check: run `pnpm dlx @tanstack/intent@0.5.7 list`, or use skills already listed in context.
- Skill guidance: if one local skill clearly matches the task, run `pnpm dlx @tanstack/intent@0.5.7 load <package>#<skill>` and follow the returned `SKILL.md`.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.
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
