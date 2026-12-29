# Proposal: from template repository to CLI

Status: draft, nothing is built yet. It would replace `docs/adr/0003-aws.md`.

## Goal

A developer who knows nothing about infrastructure runs one command and gets a repository, green
pipelines and the app live on AWS. The features of today's app stay the same, previews and rollback
included, and so does the setup for working with Claude Code.

```sh
pnpm create @gellify/app
```

## Decisions

| Topic          | Proposal                                                                       |
| -------------- | ------------------------------------------------------------------------------ |
| Options        | Frontend, backend, database. Nothing else is a choice                          |
| Generated repo | pnpm and Turborepo                                                             |
| Compute        | One container service on ECS Fargate behind a load balancer                    |
| Database       | RDS for PostgreSQL, the same engine as on laptops                              |
| Pages          | S3 and CloudFront, as today                                                    |
| Infrastructure | AWS CDK in TypeScript, which becomes CloudFormation                            |
| Pipelines      | Thin GitHub workflows that call a TypeScript program, as `scripts/aws.ts` does |
| Infra tests    | AWS Emulator on pull requests, real AWS only before a CLI release              |

## The options

A database needs a backend, so five combinations are valid:

| Combination                 | On AWS                             |
| --------------------------- | ---------------------------------- |
| Frontend                    | S3, CloudFront                     |
| Backend                     | Load balancer, ECS                 |
| Backend, database           | Load balancer, ECS, RDS            |
| Frontend, backend           | S3, CloudFront, load balancer, ECS |
| Frontend, backend, database | All of it. This is today's app     |

Five is few enough to test every combination on every pull request. Each new yes/no option can double
that, so a new option has to earn its place. Sign-in and todos need the database, and are left out
without it.

## This repository

```
template/          the complete project. It runs on its own with `pnpm dev`
packages/create/   the CLI: questions, generator, AWS and GitHub setup, doctor
tests/             the checks for every combination
```

`template/` is a real app and not files full of placeholders, so we develop it like any other
project. The generator copies it and removes what wasn't chosen. Each module lists the folders it
owns, and the few files that combine modules are generated.

## The generated project

```
apps/web/          Vite, TanStack Router
apps/api/          Hono, domains, emails
packages/db/       schema, migrations, seed
packages/shared/   permissions, locales, constants
packages/ui/       components
infra/             CDK
tooling/deploy/    deploy, preview, rollback. Runs the same on a laptop and in GitHub
tooling/config/    TypeScript and lint settings
```

## The command

1. **Checks first:** Node, Docker, the GitHub and AWS sign-in, and their rights. Each problem comes
   with the command that fixes it, before anything is created.
2. **Asks** for the name, the code owner, the modules and the AWS account.
3. **Generates** the project, installs it and starts it locally.
4. **Creates** the GitHub repository with its environments and branch rules.
5. **Creates** the AWS setup after showing what it will make.
6. **Pushes,** follows the first deploy, opens the site and prints its address.

Every step can run again and continues where it stopped. The local app is ready first. AWS takes
minutes to create a database and a CloudFront address, so the command shows progress while it waits.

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
- **Infra changed:** the infra checks, the emulator, and a comment with what would change in
  production.
- **One required check** at the end, `CI`. Required checks that are skipped by a path filter would
  block the merge forever.
- **Preview,** as today.

### Merge to `main`

```
changes ─► checks ─► infra: preview ─► infra: production ─► migrations ─► api ─► web ─► smoke test
```

| Changed                | What runs                         |
| ---------------------- | --------------------------------- |
| `apps/web`             | web                               |
| `apps/api`             | api                               |
| `packages/db`          | migrations, api                   |
| `packages/shared`      | api, web                          |
| `infra`                | infra only                        |
| `infra` and `apps/api` | infra, then api                   |
| Lockfile, `tooling`    | what Turborepo says depends on it |

- **A failed step stops everything after it.** A skipped one doesn't.
- **"Changed" means since the last successful deploy of that part,** not since the previous commit.
  Otherwise a failed deploy would be forgotten by the next merge.
- **The preview platform gets infra changes first,** so real AWS has accepted them before
  production does.
- **An infra deploy never changes the app's version.** The app deploy saves the live image in
  Parameter Store, and the infra reads it from there. Without this, an infra change would put an
  old release back.
- **Migrations run as a container inside the network,** because the database isn't public. They
  must work with the release before them, as today.

### Guardrails

- **Replacing or deleting** a database, bucket or network stops the pipeline until a person approves.
- **Production data** has deletion protection, backups, and stays when its stack is deleted.
- **A release that isn't healthy** is rolled back by ECS on its own.
- **Three GitHub roles:** one reads for pull requests, one deploys the app, one deploys the infra.
- **The infra role can't widen its own rights.** Roles for GitHub live in a setup stack that only
  the CLI changes, and every role the pipeline creates has a permissions boundary. ADR 0003 forbids
  workflows to change permissions because the repository is public, so this needs a security review.

## Previews

Creating a database and a load balancer for each pull request is slow and expensive. Instead, all
previews share one platform, separate from production:

| Shared                                           | Each pull request                              |
| ------------------------------------------------ | ---------------------------------------------- |
| Network, load balancer, cluster, RDS, CloudFront | A container, a database in RDS, a folder in S3 |

Each gets the address `pr-42.<preview domain>`. That needs a wildcard domain, which is what makes a
preview quick to create and removes the pool of spare environments. Without a domain, each preview
needs its own CloudFront address, which takes minutes, and the pool stays.

A pull request that changes the infra doesn't get its own copy. The emulator and the list of changes
cover it until the merge.

## Testing the template

| When             | What                                                                         | Combinations |
| ---------------- | ---------------------------------------------------------------------------- | ------------ |
| Pull request     | Generate, lint, typecheck, test, build, start, smoke test, Claude Code setup | 5            |
| Pull request     | Create the CDK output, rules on it, lint of the workflows                    | 5            |
| Pull request     | On the emulator: create, deploy, deploy again, change, roll back, delete     | 5            |
| Before a release | On real AWS, in a sandbox account: the whole command, then delete it         | the full one |

Combinations run side by side, and only the rows a change touches run.

### What the emulator can prove

[AWS Emulator](https://github.com/aws/aws-emulator) is AWS's own, released in November 2026. Checked in its
repository at commit `247447d`:

- It has ECS, RDS, load balancers, CloudFront, ECR and CloudFormation.
- One of its own test runs, in an issue from 25 December, passes 2377 of 3271 behaviour checks.
- Its README says not to use it to test security. So it can't tell us that a role lacks a right.
- Its guide says it matches AWS best for creating and reading resources. CloudFormation, CDK and
  running workloads vary by service.
- Open issues come close to our setup: nested stacks, `cdk bootstrap`, and some RDS stacks. We haven't
  run our own stack on it yet, which is the first step below.

How to use it:

- **Install a fixed version.** It changes many times a day, and a fix can change a test's result.
- **Give those jobs no AWS sign-in.** Without `AWS_ENDPOINT_URL` a tool calls the real AWS.
- **Move a check it gets wrong** to the release run, and say so in the test.

Missing rights, quotas and real timing show up only on AWS. That is why the release run exists: without
it we can't promise that the command works.

## What goes away

- Lambda: `src/server/lambda.ts`, `lambda-settings.ts`, `vite.aws.config.ts`
- Aurora DSQL: `src/server/db/dsql.ts`, `scripts/aws/dsql-sql.ts`, and the rules it puts on migrations
- With a preview domain: `scripts/aws/pool.ts`, `registry.ts` and `preview-pool.yml`
- `scripts/init-project.ts` and `docs/new-project.md`, which the CLI replaces

## What it costs

Today's setup costs almost nothing while idle. A load balancer, a database and containers are paid by
the hour, for production and for the preview platform. Work out the price per project before
accepting this.

## Order of work

1. **Try the emulator** with the full stack. It decides how much of the test plan holds.
2. **Split today's app** into the monorepo, still on today's AWS setup.
3. **Move to ECS and RDS,** with the new pipelines and previews.
4. **Write the generator** and the five-way checks.
5. **Write the AWS and GitHub setup** and the release run.

## Open questions

1. **Fargate or EC2?** Fargate has no machines to patch, and this proposal assumes it.
2. **Which AWS account does a new project use,** and does its developer have admin rights there? If
   not, someone has to prepare each account once.
3. **Is there a domain** for previews, such as a subdomain of `gellify.dev`?
4. **Which sandbox rules** should projects start with? The repository has none today.
