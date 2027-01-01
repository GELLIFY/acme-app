# Running the app

```sh
docker compose up -d --wait db
pnpm dev
```

`pnpm dev` creates and seeds the branch's own database on the first run, then prints the address.
Use exactly that address, because sign-in refuses any other. It writes `DATABASE_URL` and
`BETTER_AUTH_URL` to `.env.local`, which wins over `.env`.

`pnpm check` runs lint, the migration check, typecheck, tests and build, with fake env values and in
UTC. For some of them: `scripts/check.sh lint test`. It calls the tools directly, so
changing a script in `package.json` doesn't change a check. Every package there must come from the
registry by version: `link:`, `file:`, an alias or a git address fails. So does a pnpm older than
the minimum in `scripts/checks/pnpm-version.ts`. `pnpm build` alone ignores type errors.

`pnpm build` makes one build for every environment: it needs no variables, and the server checks
them when it starts. `pnpm start` runs it.

## Parts

One process serves everything. Hono answers `/api`, and the rest are the pages Vite built.

| Folder                                                  | Runs in     | Can import                                            |
| ------------------------------------------------------- | ----------- | ----------------------------------------------------- |
| `src/server`, `src/emails`, `src/env.ts`                | the server  | itself, `src/shared`                                  |
| `src/shared`                                            | both        | itself                                                |
| `src/routes`, `src/components`, `src/hooks`, `src/libs` | the browser | itself, `src/shared`, server types with `import type` |

Lint reports an import that crosses these lines, and the build fails if server code still ends up
in the browser, through any chain of imports (`scripts/vite/import-boundaries.ts`).

- **Pages:** a file in `src/routes` is a page. `routeTree.gen.ts` is generated, but commit it.
- **Calling the API:** `src/libs/api-client.ts` has the types of the REST routes, so a renamed
  field is a type error in the browser code.
- **Packages:** the build bundles everything, server included, so packages go in
  `devDependencies`. Only pino is in `dependencies`: the production image installs those. A package
  with native code can't be bundled: add it there and to `external` in `vite.config.ts`.

## Deploying

- **Container:** the `Dockerfile`, on any platform, see below.
- **AWS:** what the workflows do, see `docs/agents/aws.md`.

### The container image

```sh
docker build -t acme-app .
docker run --rm -p 3000:3000 -e DATABASE_URL -e BETTER_AUTH_SECRET -e BETTER_AUTH_URL \
  -e RESEND_API_KEY acme-app
```

`-e NAME` passes the value from your shell. Inside the container `localhost` is the container: use
`host.docker.internal` to reach a database on your machine. It listens on `PORT`, 3000 unless you
set it, and finishes the requests in progress when it gets `SIGTERM`.

It doesn't migrate the database when it starts. Before each new version, run the migrations from the
same image, see `docs/agents/database.md`.

`scripts/checks/image.sh` builds the image and tries all this with a Postgres of its own. CI runs it
as `Image`.

The image also contains the AWS Lambda Web Adapter, which lets Lambda run it. Nothing starts it
anywhere else. On Lambda, leave `PORT` at 3000: the adapter calls that one.

## Worktrees and cloud sessions

Several worktrees can run at once. When a Claude session starts, a hook installs the
dependencies and selects the branch's database. In a worktree made by hand, run `pnpm install`
and `pnpm dev` before any `db:*` command, or it uses the shared `main` database.

In cloud sessions the hook also selects Node 24 and starts Docker. Each time Claude finishes
there, another hook runs `pnpm check` and sends it back if something fails, up to three times.
