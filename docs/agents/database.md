# Database

The schema is in `src/server/db/schema`, the migrations in `src/server/db/migrations`. Every
command below works on the branch's own database, so use them freely.

| To…                                  | Run                                            |
| ------------------------------------ | ---------------------------------------------- |
| Try a schema change                  | `pnpm db:push`                                 |
| Write the migration                  | `pnpm db:generate`, and commit what it creates |
| Apply migrations                     | `pnpm db:migrate`                              |
| Start again from migrations and seed | `pnpm db:reset`                                |
| Wipe the data and seed again         | `pnpm db:seed`                                 |

- **After `db:push`, run `db:generate` and then `db:reset`.** Push records no migration, so
  `db:migrate` would fail on what it already created.
- **To drop a column or table, use `pnpm db:push --force`.** Without a terminal to confirm in,
  a plain push changes nothing but still exits 0.
- **Push, reset and seed refuse a database that isn't on this machine.**
