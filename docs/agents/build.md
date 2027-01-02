# Running the app

To start a new project from the template, see `docs/new-project.md`: one command does it. This page is about
a project that exists.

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

### What stands in front of the image

The image can't know which platform it runs on, so these variables say it. All are off by default.

| Variable             | Unset                                                   | Set                                                                                                             | What the platform in front must do                                                                            |
| -------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `TRUST_PROXY`        | the visitor's address is the connection's               | `x-viewer-ip`: it is in this header. `x-context:http.sourceIp`: it is in the JSON of this header, at this path  | always overwrite that header, also when the caller sends it                                                   |
|                      |                                                         | `1`, `2`…: so many proxies in a row, and the address is that entry of `x-forwarded-for`, counted from the right | each proxy adds the address it sees at the end of `x-forwarded-for`                                           |
| `ORIGIN_SECRET`      | everybody can call the server                           | a request without this value in `x-origin-secret` gets 403                                                      | add the header to every request, its own health checks included                                               |
| `TELEMETRY_FLUSH_MS` | telemetry goes out in the background, every few seconds | each response ends only when its telemetry is sent, or after this many milliseconds, 1 to 1000                  | nothing. Set it where the process is stopped between requests, and only with a collector that answers quickly |

- **The visitor's address** is what the limit on sign-in attempts counts by, and each session stores it.
  The server always writes `x-forwarded-for` itself, and the rest of the app reads only that. When the
  proxy's header is missing, is a list or isn't an address, or there are fewer entries than proxies,
  the connection's address is used. Behind a proxy that isn't in `TRUST_PROXY` all visitors share one
  limit, and their sessions store the proxy's address instead of theirs.
- **`TRUST_PROXY` believes whoever can reach the server.** If callers can go around the proxy, set
  `ORIGIN_SECRET` too. For no proxy leave it unset: words like `false` or `none` stop the server when
  it starts, like any value that can't be read. A header needs a hyphen in its name.
- **`ORIGIN_SECRET` has no exceptions**, `/api/health` included. The adapter for Lambda asks for `/`
  before it lets requests in and takes any status from 100 to 499 as ready, so 403 is enough. Don't
  narrow that with `AWS_LWA_READINESS_CHECK_HEALTHY_STATUS`. Empty is the same as unset. The
  server doesn't start with a value that no header can carry: only ASCII, and no space or line break
  at either end.
- **`TELEMETRY_FLUSH_MS` holds only the end**: the rest of a stream goes out as it comes. Short
  answers become streams too, so they lose their `content-length`. Without a collector that answers,
  every response takes the whole limit. The span of a request is sent with it, and it ends when the
  handler returns, not when the body is sent. OpenTelemetry also sends by itself every few seconds,
  and the response doesn't wait for a batch that left that way.

On AWS Lambda the connection is always the adapter's, so there `TRUST_PROXY` has to be set:

|                      | A stage without CloudFront: no proxy   | A stage behind CloudFront                                  |
| -------------------- | -------------------------------------- | ---------------------------------------------------------- |
| `TRUST_PROXY`        | `x-amzn-request-context:http.sourceIp` | `x-viewer-ip`, which a CloudFront function writes          |
| `ORIGIN_SECRET`      | unset: nobody is there to add it       | the value CloudFront adds to what it sends to the function |
| `TELEMETRY_FLUSH_MS` | `1000`, if the stage has a collector   | the same                                                   |

The adapter writes `x-amzn-request-context` itself from what Lambda says about the connection, over
what a caller sent. Don't use `TRUST_PROXY=1` there: AWS doesn't say that a function address adds to
`x-forwarded-for`, and a stage believed a forged one.

A release sets the first two rows by itself, see
[CloudFront in front of a stage](aws.md#cloudfront-in-front-of-a-stage). A setting of the stage called
`TRUST_PROXY` wins. Both columns have run on Lambda: sessions stored the visitor's public address, also
when the caller forged `x-forwarded-for`, `x-viewer-ip` or `x-amzn-request-context`. `TELEMETRY_FLUSH_MS` has
run only with the adapter of the image and a stand-in for Lambda.

## Worktrees and cloud sessions

Several worktrees can run at once. When a Claude session starts, a hook installs the
dependencies and selects the branch's database. In a worktree made by hand, run `pnpm install`
and `pnpm dev` before any `db:*` command, or it uses the shared `main` database.

In cloud sessions the hook also selects Node 24 and starts Docker. Each time Claude finishes
there, another hook runs `pnpm check` and sends it back if something fails, up to three times.
