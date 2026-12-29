# Proposal: from template repository to CLI

Status: draft, nothing is built yet. It would replace `docs/adr/0003-aws.md`.

## Goal

A developer runs one command on their computer and gets a project with code, pipelines and a place to
run on AWS, without knowing infrastructure. The features of today's app stay the same, previews and
rollback included, and so does the setup for working with Claude Code.

```sh
pnpm create @gellify/app
```

What it has to respect:

- **The code knows no cloud.** Standard PostgreSQL and a standard container, so the same project also
  runs with Docker on a client's own machine.
- **AWS keeps the platform running,** not GELLIFY. No servers of ours to patch, restore or scale.
- **Preview and production deploy in under a minute.**
- **Ideally under €20 a month, at most €50.**
- **Any AWS account,** GELLIFY's or a client's.

## Decisions

| Topic          | Proposal                                                                        |
| -------------- | ------------------------------------------------------------------------------- |
| Options        | Frontend, backend, database. Nothing else is a choice                           |
| Generated repo | pnpm and Turborepo                                                              |
| Runs on        | The project's container on Lambda, pages on S3 and CloudFront                   |
| Database       | Amazon RDS for PostgreSQL 17                                                    |
| Previews       | A Lambda function for each pull request, one shared database server             |
| Infrastructure | One CloudFormation file, as today                                               |
| First setup    | From the computer of whoever creates the project, with their AWS and GitHub CLI |
| After that     | GitHub Actions, without stored AWS keys                                         |

## Where it runs

Frankfurt list prices in dollars on 29 December, 730 hours, before tax.

| Option                          | A month                            | Why, or why not                                         |
| ------------------------------- | ---------------------------------- | ------------------------------------------------------- |
| **Lambda and RDS**              | $35-40 live, about $20 before that | Proposed. Costs nothing while idle, except the database |
| ECS Fargate, load balancer, RDS | $56, plus previews                 | Always on. For live connections or jobs over 30 minutes |
| EC2 with Docker                 | $33                                | We would have to restore, patch and scale it            |
| Lambda and Aurora DSQL, today   | under 5                            | Not standard PostgreSQL                                 |

The $35-40 are two `db.t4g.micro` databases with 20 GB each ($16.60 each), one for production and one for
previews. The rest is an estimate for Lambda, storage and logs at light traffic.

**Before going live there is only one database server.** `main` and the previews share it, each with its
own database and user, because there is no real data yet. `pnpm setup:aws --production` adds the
production one on the day it is needed.

What AWS doesn't do for us: choose a bigger database when it fills up, or keep a standby. Without a standby
(about $17 more) a database failure means waiting until AWS has recovered it. The setup adds an alert for
disk, connections and cost.

### Previews

|                                    | One forgotten | Ten forgotten |
| ---------------------------------- | ------------- | ------------- |
| **Lambda, shared database server** | cents         | cents         |
| Fargate, always on                 | $12           | $119          |

- **The app stops by itself.** Lambda bills nothing while nobody uses the preview.
- **The database server is one for all.** Its price is the same with one preview or ten.
- **Closing the pull request deletes the preview.** A nightly job removes what a failed cleanup left.
- **The address comes from AWS** with the function, so previews need no domain.

Left out on purpose:

- **A database that pauses** (Aurora Serverless). At 160 hours of use a month it costs about $11 instead of
  $17, but waking takes about 15 seconds, and longer after a day.
- **Switching RDS off at night.** AWS says starting it takes from minutes to hours.
- **Deleting old previews that are still open.** They cost next to nothing.

### Reaching the internet

The app sits in a private network with the database. The managed way out over IPv4 (a NAT gateway) costs
about $42 a month with its address, more than everything else. Over IPv6 it is free, if the other side
answers. Looked up on 29 December:

| Service         | IPv6 | So                                                                               |
| --------------- | ---- | -------------------------------------------------------------------------------- |
| Resend, web API | Yes  | Works                                                                            |
| Resend, SMTP    | No   | Use the web API on AWS                                                           |
| Amazon SES      | Yes  | Works                                                                            |
| SigNoz Cloud    | No   | Send telemetry through our CloudFront, which can reach it over IPv4. To be tried |

A project that calls other systems without IPv6 needs the NAT gateway. The setup asks, and shows the cost.

### Measured

With today's app in Docker on a 4-core cloud machine, not on AWS: build 6 s, first healthy answer 1 s after
starting, copy of a small database for a preview 0.3 s. Today's previews on Lambda take 37 to 48 s, with
DSQL. Times with RDS are still to be measured.

## The command

It uses the AWS CLI and GitHub CLI that are signed in on the computer. GELLIFY keeps no central
service and no access to a client's account.

1. **Checks** the tools, the sign-ins and their rights. Each problem comes with the command that fixes
   it, before anything is created.
2. **Asks** for the name, the code owner and the modules, and creates the folder. The project already
   runs with `pnpm dev`.
3. **Asks whether to set up AWS now.** If so, it shows the account's name and number and asks to
   confirm, because the wrong account is the worst mistake here.
4. **Creates** the network, the database and the roles for GitHub, after showing the list and the monthly cost.
5. **Creates** the GitHub repository, its environments, branch rules and settings. It makes up the
   secrets it can and asks for the others. They go to Parameter Store, not to GitHub.
6. **Pushes.** From here on the pipeline does the first deploy, like every later one.

Steps 3 to 6 are also a command in the project, `pnpm setup:aws`, for later or after a failure. It can
run again, and continues where it stopped. Today's `pnpm aws setup` and `pnpm aws github` are the
starting point.

### Who does the first setup

| Option                                    | For                                  | Against                                         |
| ----------------------------------------- | ------------------------------------ | ----------------------------------------------- |
| **The developer's computer** (proposed)   | Works on any account, nothing to run | Needs admin rights there, once                  |
| A file the client's administrator applies | The developer needs no rights        | Waits for someone else                          |
| A central GELLIFY service                 | Nothing to install                   | Needs access to every client, and has to be run |

Build the first, and let the second fall out of it: the setup is one CloudFormation file, so
`pnpm setup:aws --export` can write it for the administrator. This replaces the central kit and web
page of the 26 December plan.

## The generated project

```
apps/web/          Vite, TanStack Router
apps/api/          Hono, domains, emails
packages/db/       schema, migrations, seed
packages/shared/   permissions, locales, constants
packages/ui/       components
infra/             the CloudFormation file, and Docker Compose for other machines
tooling/deploy/    setup, deploy, preview, rollback
tooling/config/    TypeScript and lint settings
```

In production, pages go to S3 and the api to Lambda, so each deploys on its own. A preview is one container
with both, as in today's `Dockerfile`.

To stay free of clouds, lint refuses AWS libraries in `apps` and `packages`. The container gets a small
adapter that turns Lambda calls into normal web requests, so the app doesn't know where it runs. On a
client's machine the same container runs with Docker Compose. That edition isn't part of the first version.

## Working with Claude Code

Every generated project comes with today's setup, ready on a laptop and in cloud sessions. It is part
of the template like the code, and not an option.

| Part                       | Today                                                      | In the generated project                                                  |
| -------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| `AGENTS.md`, `docs/agents` | Rules, and one page per topic                              | Same, for the monorepo. Only pages of the chosen modules                  |
| `REVIEW.md`                | What `/code-review` looks for                              | Same, plus rules for infra                                                |
| Skills                     | `verify`, and ten from others pinned in `skills-lock.json` | Same. UI skills only with a frontend, sign-in skills only with a database |
| Session start hook         | Installs, starts Docker, gives the branch its database     | Same. The database step only with a database                              |
| Stop hook                  | In the cloud, Claude can't finish while checks fail        | Same, but only checks what changed, so it stays quick                     |
| Permissions                | Refuses secrets, merges, branch rules, wiping databases    | Same, plus deploying or deleting infra by hand                            |
| Sandbox                    | Not in the repository's settings                           | To decide, see the open questions                                         |
| Worktrees                  | Own database and address per branch                        | Same                                                                      |
| Plugin, editor settings    | `mattpocock-skills`, VS Code, Zed                          | Same                                                                      |

New for infra: a page in `docs/agents` and a skill that says how to change it, try it on the emulator
and read the list of changes. With them, someone who doesn't know AWS can ask Claude for a change,
and the pipeline still decides whether it may go live.

Two things to get right:

- **npm leaves symbolic links out of packages,** and `.claude/skills` is made of them. The generator
  creates them again.
- **This repository needs its own setup too,** for work on the CLI. It must not end up in generated
  projects.

The checks for every combination also cover this: the hooks run and pass on a new project, every link
leads to a file, and no page or skill mentions a module that isn't there.

## Pipelines of the generated project

### Pull request

- **Only what changed:** Turborepo knows which packages depend on which, and caches the rest.
- **Infra changed:** a check of the file, and a comment with what would change in production.
- **One required check** at the end, `CI`. Required checks that are skipped by a path filter would
  block the merge forever.
- **Preview:** own address, function and database. Deleted when the pull request closes.

### Merge to `main`

```
checks ────────────────┐
build images, upload ──┼─► infra ─► migrations ─► api ─► web ─► smoke test
```

Checks and builds run side by side, and nothing goes live before the checks pass.

| Changed                | What runs                         |
| ---------------------- | --------------------------------- |
| `apps/web`             | web                               |
| `apps/api`             | api                               |
| `packages/db`          | migrations, api                   |
| `packages/shared`      | api, web                          |
| `infra`                | infra                             |
| `infra` and `apps/api` | infra, then api                   |
| Lockfile, `tooling`    | what Turborepo says depends on it |

- **A failed step stops everything after it.** A skipped one doesn't.
- **"Changed" means since the last successful deploy of that part,** not since the previous commit.
  Otherwise a failed deploy would be forgotten by the next merge.
- **A new version is uploaded beside the old one.** Visitors move only once it is healthy, and rollback
  moves them back.
- **Migrations run as a one-off Lambda** with the same image, because GitHub can't reach the database.
- **An infra change can take minutes,** outside the one-minute target.

### Guardrails

- **Replacing or deleting a database** stops the pipeline until a person approves.
- **AWS refuses to delete the production database** while its protection is on, and keeps a last backup.
- **Three GitHub roles:** one reads for pull requests, one deploys the app, one changes the infra.
- **No role can widen its own rights.** Permissions change only with `pnpm setup:aws`, by a person, as
  ADR 0003 asks.
- **The setup has a budget alert,** at the cost it showed.

## This repository

```
template/          the complete project. It runs on its own with `pnpm dev`
packages/create/   the CLI: questions, generator, setup
tests/             the checks for every combination
```

`template/` is a real app and not files full of placeholders, so we develop it like any other project.
The generator copies it and removes what wasn't chosen. Each module lists the folders it owns, and the
few files that combine modules are generated.

A database needs a backend, so five combinations are valid: frontend, backend, both, and each backend
one with a database. Five is few enough to test them all. Each new yes/no option can double that.

| When             | What                                                                        | Combinations |
| ---------------- | --------------------------------------------------------------------------- | ------------ |
| Pull request     | Generate, lint, typecheck, test, build, Claude Code setup                   | 5            |
| Pull request     | The container in Docker with PostgreSQL: start, migrate, smoke test         | 5            |
| Pull request     | Setup, preview, deploy and rollback on AWS Emulator, where it supports them | the full one |
| Before a release | The whole command on real AWS, in a sandbox account, then delete it         | the full one |

The app is tested without AWS on every pull request. What needs AWS runs on the emulator, and we still have
to find out how much of our setup it supports.

[AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html) doesn't evaluate
permissions the way AWS does, so a missing right shows up only in the release run. Use a fixed version of
it, and give those jobs no AWS sign-in: without `AWS_ENDPOINT_URL` a tool calls the real AWS.

## What goes away

- Aurora DSQL: `src/server/db/dsql.ts`, `scripts/aws/dsql-sql.ts`, and the rules it puts on migrations
- The Lambda entry inside the app: `src/server/lambda.ts`, `lambda-settings.ts`, `vite.aws.config.ts`
- The pool of spare previews: `scripts/aws/pool.ts`, `registry.ts` and `preview-pool.yml`
- `scripts/init-project.ts` and `docs/new-project.md`, which the CLI replaces

## Order of work

1. **Prototype on real AWS.** The container on Lambda with RDS, email and telemetry over IPv6, then ten
   preview and ten production deploys with their times. If it fails, the same container goes to Fargate.
2. **Move this app to it,** still as one repository, with previews and rollback.
3. **Split it** into the monorepo, with pipelines that deploy only what changed.
4. **Write the generator** and the checks for five combinations.
5. **Write the setup** and the release run.

## Open questions

1. **Can `main` and the previews share a database server until a project goes live?**
2. **A standby for the production database,** about $17 a month: always, or when a project asks?
3. **Which AWS account** can the prototype use?
4. **Which sandbox rules** should projects start with? The repository has none today.
