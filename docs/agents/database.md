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

## Migrating from the container image

The image contains the migrations and a command that applies the missing ones:

```sh
docker run --rm -e DATABASE_URL acme-app node dist/server/migrate.js
```

It needs only `DATABASE_URL`, and `DB_AUTH` if you use it, not the other variables of the app. It
doesn't read `.env`, so they must be in the environment.

- **Run it once per release**, before the new version starts. If two runs start together, the second
  waits for the first and then finds nothing to do. They use a Postgres advisory lock, which belongs
  to a connection: give it the address of the database, not of a pooler in transaction mode.
- If it fails, it says why and exits with 1. It gives up after five minutes. For a migration that
  needs longer, add `--timeout=<seconds>`. The time it waits for another run counts too.
- When it gives up, Postgres still finishes the statement it is running and only then discards the
  work, unless it was already committing. A new run waits for that, and if the work was committed it
  finds the migration applied.
- It can't migrate Aurora DSQL.

After `pnpm build` it also works without the image, with the folder as its argument:
`node dist/server/migrate.js src/server/db/migrations`.

## Signing in without a password

With `DB_AUTH=aws-iam` the app signs in to the Postgres of `DATABASE_URL` with a token made from the
AWS credentials of the process, a new one for each connection. For Amazon RDS and Aurora PostgreSQL;
Aurora DSQL has its own setting, `DSQL_ENDPOINT`.

```sh
DB_AUTH=aws-iam
AWS_REGION=eu-central-1
DATABASE_URL=postgres://app@<host>:5432/main
```

What it needs on AWS:

- the database user has the role for it: `GRANT rds_iam TO app;`
- the AWS role of the container allows `rds-db:connect` for that user
- the container has `AWS_REGION` and the credentials of that role

What it does with the URL:

- It uses only the host, port, user and database, and `sslmode=no-verify`. A password there is
  ignored. Without a host or a user it refuses to start.
- **The connection always uses TLS and checks the certificate**, unless the URL has
  `sslmode=no-verify`. Instance and cluster endpoints use Amazon's own RDS authorities, which Node
  doesn't know: mount AWS's bundle in the container and set `NODE_EXTRA_CA_CERTS`. RDS Proxy and
  Aurora express (internet access gateway) use public AWS certificates and need nothing.

## On AWS

`staging` and `production` use Aurora PostgreSQL, and a release runs the migrations from its image.
Previews use Aurora DSQL, which is almost Postgres: the deploy converts the migrations for it, so write
them as always.

**A migration must work with the release before it.** It runs before the new release goes live, and going
back doesn't undo it. Add first, and remove in a later release, not just a later merge. `pnpm check`
refuses drops, renames, column type changes and `TRUNCATE`, see below.

What differs in a preview:

- **Statements run one by one**, so a migration that fails stays half done. Running it again goes
  on where it stopped.
- **Each index or foreign key adds 1 to 32 seconds** to the deploy.
- **Two simultaneous changes to a row:** DSQL rejects one, and `src/server/db/dsql.ts` runs it
  again. That covers single queries. A transaction has to start over by itself.
- **At most 3,000 changed rows** in one transaction.

## Dropping, renaming or changing a type

`pnpm check` fails on a migration that drops or renames a table or column, or changes a column's
type, because the version still running would break. It also fails on `TRUNCATE`, because going back
doesn't bring the data back. To rename or change a type, add the new column,
copy the data, and drop the old one in a later release.

"Stop using a column" and "drop it" must go out in two releases. Two merges are not enough: a
release carries everything merged since the last one. Before you merge the drop, check that
production already runs the code that stopped using the column.

Once no running release uses the old one, allow the statement with a comment on the line above it:

```sql
-- allow-destructive: nothing has read "nickname" since the previous release
ALTER TABLE "acme_user" DROP COLUMN "nickname";
```

It covers only that statement and needs a reason. The check doesn't see everything that can break
the running version, such as a new `NOT NULL` column without a default.
