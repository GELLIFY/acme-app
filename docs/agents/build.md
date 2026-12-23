# Running the app

```sh
docker compose up -d --wait db
pnpm dev
```

`pnpm dev` creates and seeds the branch's own database on the first run, then prints the address.
Use exactly that address, because sign-in refuses any other. It writes `DATABASE_URL` and
`BETTER_AUTH_URL` to `.env.local`, which wins over `.env`.

`pnpm check` runs lint, typecheck, tests and build with fake env values. For some of them:
`scripts/check.sh lint test`. `pnpm build` alone ignores type errors.

## Worktrees and cloud sessions

Several worktrees can run at once. When a Claude session starts, a hook installs the
dependencies and selects the branch's database. In a worktree made by hand, run `pnpm install`
and `pnpm dev` before any `db:*` command, or it uses the shared `main` database.

In cloud sessions the hook also selects Node 24 and starts Docker. Each time Claude finishes
there, another hook runs `pnpm check` and sends it back if something fails, up to three times.
