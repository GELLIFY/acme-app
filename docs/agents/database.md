# Database

Use these rules before changing schema, migrations, or seed data.

## Drizzle schema and migrations

- Drizzle schema lives in `src/server/db/schema`.
- Migrations live in `src/server/db/migrations`.
- For schema changes, update the Drizzle schema first, then run `pnpm db:generate`.
- Commit the generated SQL migration and migration metadata with the schema change.
- Apply migrations with `pnpm db:migrate`.

## Trying out a schema with db push

`pnpm db:push` applies the schema straight to this branch's own database, creating
and seeding it first if needed. Use it freely to try out a schema. It always targets the
branch database, whatever `DATABASE_URL` says, and refuses one that is not on this
machine. `drizzle-kit push` on its own skips both.

A push that would lose data, such as dropping a column, asks for confirmation. Agents
can't answer it: the push then prints an error, changes nothing and still exits 0. Use
`pnpm db:push --force` for those.

Push records no migration, so before you commit:

1. `pnpm db:generate` to write the migration.
2. `pnpm db:reset` to rebuild the database from the migrations and seed. Without it,
   `pnpm db:migrate` fails on tables that push already created. The dev server can
   keep running, but you have to sign in again.

## Env loading for db tooling

`drizzle-kit` (migrate/push/studio) and the `bun`-run seed scripts load env through
`src/load-env.ts`, which mirrors `next dev` precedence: `.env.local` overrides
`.env`, even though drizzle-kit loads `.env` by itself first. This is what makes
`pnpm db:migrate` / `db:seed` / `db:studio` target the **current worktree's** branch
database (written to `.env.local` by `predev`, and by the `SessionStart` hook in Claude
sessions) rather than the shared `main` database in `.env`. Real `process.env` still wins,
so the explicit `DATABASE_URL` that `provision-db.ts` injects is preserved.

## Seed data

`pnpm db:seed` resets and seeds local data. It refuses to run against a database
that is not on this machine, unless `ALLOW_DB_RESET_HOST` names its exact host. It creates a default credential user:

- Email: `matteo.badini@gellify.com`
- Password: `password`

Use this account for local manual testing after seeding.

## Integration tests

Database integration tests should rely on `src/tests/testing-db.ts`. That helper
mocks the app database with in-memory PGlite, applies migrations before each
test, seeds a fixed test user, and resets state after each test.
