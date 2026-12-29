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

- **The code knows no cloud.** Standard PostgreSQL and Docker, so the same project runs on a client's
  own machine.
- **Preview and production deploy in under a minute.**
- **Ideally under €20 a month, at most €50.**
- **Any AWS account,** GELLIFY's or a client's.

## Decisions

| Topic          | Proposal                                                                          |
| -------------- | --------------------------------------------------------------------------------- |
| Options        | Frontend, backend, database. Nothing else is a choice                             |
| Generated repo | pnpm and Turborepo                                                                |
| Runs on        | Docker Compose on a Linux machine: EC2 on AWS, the client's own machine elsewhere |
| Database       | PostgreSQL 17 in Docker. Amazon RDS when a project needs it                       |
| Web server     | Caddy, for HTTPS and for switching versions                                       |
| Infrastructure | One CloudFormation file, as today                                                 |
| First setup    | From the computer of whoever creates the project, with their AWS and GitHub CLI   |
| After that     | GitHub Actions, without stored AWS keys                                           |

## Where it runs

Compared on 26 December in "Cloud-agnostic template: architecture and plan", with prices checked again
on 29 December: Frankfurt list prices in dollars, 730 hours, before tax.

| Option                                       | A month | Why, or why not                                         |
| -------------------------------------------- | ------- | ------------------------------------------------------- |
| **EC2 with Docker,** production and previews | $33     | Proposed. The same files run on a client's machine      |
| The same, production database on RDS         | $50     | For projects that can't risk managing their data        |
| ECS Fargate, load balancer, RDS              | $56     | Without previews. Deploys under a minute are unproven   |
| Lambda and RDS                               | $26-30  | Estimate of 26 December. Needs code only for Lambda     |
| Lambda and Aurora DSQL, today                | under 5 | Not standard PostgreSQL, and needs code only for Lambda |

The $33 are a `t4g.small` for production ($20.50) and a `t4g.micro` for previews ($12.60), each with its
disk and address. Previews get their own machine, because they run code nobody has reviewed yet.

What one machine gives up:

- **If it breaks, the app is down** until it is restored. There is no second copy.
- **It grows by choosing a bigger machine,** with a short stop.
- **We look after it.** The setup turns on security updates, and copies the database to S3 all the
  time. A backup nobody has restored doesn't count, so the setup restores one.

RDS changes only `DATABASE_URL`. A project that outgrows one machine can take the same images to ECS,
but we don't build that now.

### Measured

On a 4-core cloud machine on 29 December, with today's app, not on AWS:

| What                                        | Result                               |
| ------------------------------------------- | ------------------------------------ |
| Build                                       | 6 s                                  |
| New version, from start to visitors on it   | 1 s, and all 1,127 requests answered |
| Rollback                                    | 1 s                                  |
| Copy of a small database for a preview      | 0.3 s                                |
| Memory of one idle app                      | 48 to 56 MB                          |
| Memory of PostgreSQL with 12 apps connected | 69 MB                                |

So the deploy itself is quick. The rest of the minute is GitHub starting a job, installing, and moving
the image, and needs a prototype on real AWS. No spare environments are needed any more.

## The command

It uses the AWS CLI and GitHub CLI that are signed in on the computer. GELLIFY keeps no central
service and no access to a client's account.

1. **Checks** the tools, the sign-ins and their rights. Each problem comes with the command that fixes
   it, before anything is created.
2. **Asks** for the name, the code owner and the modules, and creates the folder. The project already
   runs with `pnpm dev`.
3. **Asks whether to set up AWS now.** If so, it shows the account's name and number and asks to
   confirm, because the wrong account is the worst mistake here.
4. **Creates** the machines and the roles for GitHub, after showing the list and the monthly cost.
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
infra/             the CloudFormation file, Docker Compose, Caddy
tooling/deploy/    setup, deploy, preview, rollback
tooling/config/    TypeScript and lint settings
```

Web and api are separate images, so each deploys on its own. On a client's machine the same Compose file
runs without `infra/`'s CloudFormation part.

To stay free of clouds, lint refuses AWS libraries in `apps` and `packages`. Email goes through standard
SMTP, because Resend's own API may not be reachable from a client's network.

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
- **Preview:** own address, containers and database, on the preview machine. Deleted when the pull
  request closes.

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
- **A new version starts beside the old one.** Visitors move only once it is healthy.
- **GitHub never opens a connection to the machine.** It asks AWS Systems Manager to run the deploy
  script there. On a client's machine the same script is started over SSH.
- **An infra change can take minutes,** outside the one-minute target.

### Guardrails

- **Replacing or deleting** a machine, disk or database stops the pipeline until a person approves.
- **The disk with the data is separate from the machine,** and stays when the machine or stack goes.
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

| When             | What                                                                               | Combinations |
| ---------------- | ---------------------------------------------------------------------------------- | ------------ |
| Pull request     | Generate, lint, typecheck, test, build, Claude Code setup                          | 5            |
| Pull request     | The real deploy in Docker: first version, second version, failed version, rollback | 5            |
| Pull request     | The CloudFormation file and `setup:aws` on AWS Emulator                            | the full one |
| Before a release | The whole command on real AWS, in a sandbox account, then delete it                | the full one |

Running on Docker changes what we can prove. The deploy is tested for real on every pull request, with no
AWS and no emulator. AWS Emulator only has to cover the small setup: machines, disks and roles.

[AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html) doesn't evaluate
permissions the way AWS does, so a missing right shows up only in the release run. Use a fixed version of
it, and give those jobs no AWS sign-in: without `AWS_ENDPOINT_URL` a tool calls the real AWS.

## What goes away

- Lambda: `src/server/lambda.ts`, `lambda-settings.ts`, `vite.aws.config.ts`
- Aurora DSQL: `src/server/db/dsql.ts`, `scripts/aws/dsql-sql.ts`, and the rules it puts on migrations
- The pool of spare previews: `scripts/aws/pool.ts`, `registry.ts` and `preview-pool.yml`
- `scripts/init-project.ts` and `docs/new-project.md`, which the CLI replaces

## Order of work

1. **Prototype on real AWS:** one machine, ten preview and ten production deploys, with their times.
2. **Move this app to it,** still as one repository, with previews and rollback.
3. **Split it** into the monorepo, with pipelines that deploy only what changed.
4. **Write the generator** and the checks for five combinations.
5. **Write the setup** and the release run.

## Open questions

1. **Is one machine acceptable for production?** If it breaks, the app is down until it is restored.
2. **Database on the machine or on RDS** by default? This proposal starts with the machine, $17 cheaper.
3. **Which address before a project has a domain?** HTTPS and passkeys need a fixed one. A subdomain of
   GELLIFY's domain would do, and previews need a wildcard record.
4. **Which sandbox rules** should projects start with? The repository has none today.
