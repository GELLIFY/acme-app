# Acme App

GELLIFY's starting point for new products, built with Next.js, TypeScript, tRPC, Hono, Drizzle,
Better Auth and shadcn/ui. More at [gellify.dev](https://gellify.dev).

> Starting a product from this template? Replace this page with your own, and put your team in
> [`.github/CODEOWNERS`](.github/CODEOWNERS).

## Getting started

You need [fnm](https://github.com/Schniz/fnm), [pnpm](https://pnpm.io),
[bun](https://bun.sh) and [Docker](https://www.docker.com).

```sh
fnm use
pnpm install
cp .env.example .env
```

Fill in `BETTER_AUTH_SECRET` and `RESEND_API_KEY` in `.env`, then start the database and the app:

```sh
docker compose up -d --wait db
pnpm dev
```

Open the address it prints. Each branch gets its own address and database, already seeded.
The login is at the top of [`seed.ts`](src/server/db/seed.ts).

## More

- [`docs/agents/`](docs/agents/): running the app, database and tests
- [`docs/adr/`](docs/adr/): why things are the way they are
- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to propose a change
