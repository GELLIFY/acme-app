# AWS

CloudFront serves the pages from S3 and sends `/api` to a Lambda function, which uses an Aurora DSQL
database. Every environment has its own four, in Frankfurt. Why: `docs/adr/0003-aws.md`.

| Event                                                           | Workflow                  | What happens                                                                   |
| --------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------ |
| Push or label                                                   | `deploy-preview.yml`      | Updates the PR's environment, if the PR needs a preview                        |
| Merge to `main`                                                 | `deploy-staging.yml`      | Releases to the stage `staging`, if the project has it                         |
| Started by hand, or by `deploy-staging.yml` with `AUTO_PROMOTE` | `promote.yml`             | Releases to the stage `production`, if the project has it, what `staging` runs |
| Started by hand                                                 | `deploy-production.yml`   | Checks, then goes live. Goes back by itself if it fails                        |
| Started by hand                                                 | `rollback-production.yml` | Puts an earlier release back                                                   |
| PR closed, daily                                                | `preview-pool.yml`        | Deletes old environments and keeps one ready                                   |
| Every night                                                     | `nightly.yml`             | Tries the stages on one of its own, if the project has the role for it         |

## Previews

A PR gets a preview when it has the `preview` label, or changes a migration, the deploy itself or
code that runs only on AWS, such as `src/server/lambda.ts`. `deploy-preview.yml` has the exact list.
Dependencies are not on it. For those, or anything else to try on AWS, ask for one. It needs no push:

```sh
gh pr edit <number> --add-label preview
```

Each push then updates it, and stops the deploy of the one before. Changing any other label deploys
again too. Removing the label keeps the preview until the PR closes, but pushes may no longer update it.
PRs from forks and Renovate never get one.

An environment takes minutes to create, so one is always ready: the spare. A PR takes it on its first
deploy and keeps it, and the pool makes the next one. If two PRs need one together, the second waits.

Sign in with `dev@example.com` and `password`. Anyone with the address can open a preview, and code
in a PR can read everything previews have. Use only test data and test keys there.

## Release

A merge to `main` doesn't release production. To release, run **Deploy production** in GitHub on `main`, or:

```sh
gh workflow run deploy-production.yml --ref main
```

It releases everything merged until then, new migrations included.

### What keeps other branches out

Two locks. Each one alone refuses a release from a branch, and `Roll back production` too:

|                     | GitHub: the `production` environment | AWS: the role `github-production`     |
| ------------------- | ------------------------------------ | ------------------------------------- |
| Accepts only `main` | With a deployment branch rule        | With a condition on the token's `ref` |
| Written by          | `pnpm aws github`                    | `pnpm aws setup`                      |
| Works for           | Public repos, private on a paid plan | Every plan                            |
| Private on Free     | Seen working, but not promised       | The one to rely on                    |
| Who could remove it | An admin of the repo                 | An admin of the AWS account           |

The preview pool has the same two. The workflow also stops at once on another branch, but only to
save time, because a branch can change its own copy of the file.

**GitHub's lock** is promised for public repos, and for private ones on GitHub Pro, Team or Enterprise
([GitHub's documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#deployment-branches-and-tags)).
On 2027-01-01, in a new private repo of an organization on the Free plan, GitHub accepted the rules
and applied them: it kept a branch and a pull request out of `production`, and let `main` in. GitHub
doesn't document that, so it can stop without notice. Its documentation even says that a public repo
that becomes private on that plan keeps its rules and
[ignores them](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
There, rely on AWS's lock: before you make a connected public repo private, check that it is in force,
as [below](#getting-awss-lock-in-an-older-project).

Two things look like a lock and are not. GitHub creates an environment, without rules, when the first
run names it. And an environment limited to "selected branches" with an empty list lets every branch
in. So `pnpm aws github` writes the rules on every plan, reads them back, and stops if one is missing.

**AWS's lock** reads the branch from the token GitHub signs. The token's `sub` can't show it: for a
job with an environment it [names only the environment](https://docs.github.com/en/actions/reference/security/oidc#filtering-for-a-specific-environment).
So the role also checks `ref`, which AWS
[supports since February 2026](https://aws.amazon.com/about-aws/whats-new/2026/01/aws-sts-supports-validation-identity-provider-claims/)
([all the keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html#condition-keys-wif)).
It needs no setting on GitHub. On the same private repo on the Free plan, the token had what the roles
ask for: the environment in `sub`, and in `ref` the real branch, such as `refs/heads/main`. A branch
had the same `sub` as `main`, so only `ref` tells them apart. Nobody has signed in to AWS from such a
repo yet: check the first sign-in as [below](#getting-awss-lock-in-an-older-project).

Neither lock protects `main` itself. A private repo on the Free plan can't have rules for `main`, so
there anyone with write access can push to it and release. The `github-preview` role checks no
branch, because it runs the code of pull requests and whoever can push a branch can open one.

#### When GitHub refuses its lock

`pnpm aws github` tries all three environments and names each one that GitHub doesn't limit. Then it
stops before it saves the account number, and without that number the template's workflows can't sign
in. That protects nothing: a branch can write the number in its own copy. Only the condition on `ref`
does. A number saved earlier stays.

First read the message: you need admin rights on the repo. If the plan is the reason, AWS's lock is
the only one. If that is enough for you, run `pnpm aws setup`, read the condition as in step 1
[below](#getting-awss-lock-in-an-older-project), then save the number yourself:

```sh
gh secret set AWS_ACCOUNT_ID --body "$AWS_ACCOUNT_ID"
```

Run `pnpm aws github` again after a move to a paid plan, and after a change between public and private.

#### Getting AWS's lock in an older project

Take the new `infra/template.yaml` and `scripts/aws/setup.ts`, then run `pnpm aws setup`. Before the
question it shows the name of the repo that the roles trust, and the changes. For this update they
are exactly two, `Modify` for `GitHubPool` and for `GitHubProduction`. Answer no if you see:

- **`GitHubPreview`**: the name of the repo changed, and with a wrong one AWS refuses every workflow.
  It is expected only after you renamed or transferred the repo, or chose GitHub's new format with ids.
- **`REPLACED` or `MAY BE REPLACED`**: AWS would, or might, delete that part and make a new one.
- **Anything else**: the template has other changes that nobody applied yet. Look at those first.

To check that the lock is in force, from the safest:

1. Read the condition. It must show `token.actions.githubusercontent.com:ref` with `refs/heads/main`:

   ```sh
   aws iam get-role --role-name acme-app-github-production \
     --query 'Role.AssumeRolePolicyDocument.Statement[].Condition'
   ```

2. Start **Preview pool** by hand on `main`. "Sign in to AWS" must pass. The condition has the same
   form as production's, and production isn't touched. The next run that starts by itself must pass too.
3. To see production's role sign in without a release, start **Roll back production** on `main` with
   the release `none`. "Sign in to AWS" must pass, and then the run must fail with "There is no release
   none". It changes nothing, because no release can have that name.

## Rollback

Run **Roll back production** in GitHub. Empty means the release before the current one. Then revert
the change on `main`, or the next release brings it back. The database stays as it is.

In an emergency, from a laptop with AWS access:

```sh
pnpm aws releases
pnpm rollback            # or: pnpm rollback <commit or id>
```

A commit means its newest release. If it was released twice, use the id from the list.

## Settings and secrets

They live in AWS Parameter Store, as `/acme-app/production/<NAME>` and `/acme-app/preview/<NAME>`.
Add a value before you release the code that needs it:

```sh
aws ssm put-parameter --region eu-central-1 --type SecureString --overwrite \
  --name /acme-app/production/RESEND_API_KEY --value <value>
pnpm aws settings        # production. Previews get theirs from the pool
```

The next deploy uses it. A release keeps the values it was deployed with, also after a rollback.

`RELEASE`, `APP_ENV`, `BETTER_AUTH_URL` and the database are not there: the deploy puts them in the
release, see `src/server/lambda-settings.ts`.

## Logs, traces and metrics

The app sends all three with OpenTelemetry and knows nothing about where they go. To choose a
backend, set `OTEL_EXPORTER_OTLP_ENDPOINT`, and `OTEL_EXPORTER_OTLP_HEADERS` if it needs a key, in
Parameter Store, for each stage on its own. Until then OpenTelemetry is off.

- All three carry `deployment.environment.name`, such as `production` or `pr-42`, and the release in
  `service.version`.
- Log lines also go to stdout, which AWS keeps in CloudWatch, in `/acme-app/production` (90 days)
  and `/acme-app/preview/<slot>` (14 days, deleted with the environment). Filter with
  `{ $.['deployment.environment.name'] = "pr-42" }`.
- Visitors don't wait for it. Lambda streams the response, and the app sends the rest after its end,
  for at most a second. Until then that instance takes no other request.

## Stages from the container image

A stage is the app from its [container image](build.md#the-container-image) on Lambda, with its own
Aurora PostgreSQL database. Stages will replace the production and the previews above. Today they
stand next to them. Workflows release to [`staging`](#a-release-at-every-merge) and
[promote to `production`](#promoting-to-production), and for the rest a person runs the commands from a
laptop with AWS access and Docker.

```sh
pnpm aws push                         # build the image, put it in the registry, print its digest
pnpm aws up staging                   # create the stage, or change it. Shows the changes and asks
pnpm aws up staging --github          # the same, with a role that lets GitHub release to it
pnpm aws up staging --cloudfront      # the same, with CloudFront in front of it
pnpm aws github staging               # let only main use the stage's environment on GitHub
pnpm aws release staging sha256:…     # the migrations of that image, then the image
pnpm aws running staging              # print the digest of the image it runs
pnpm aws promote staging production   # run there the image that staging runs
pnpm aws back production              # the image from before
pnpm aws stages                       # what each one runs, and what it can go back to
pnpm aws down try-1                   # delete a stage and all its data
pnpm aws remove-registry              # delete the registry, once no stage uses it
```

`push` builds the folder as it is, for arm64. A digest names one image forever, so what you promote is
exactly what you tried. An image that didn't change keeps its digest. The registry scans each one for known
vulnerabilities: read the result in the AWS console. `push` and `up` ask only when
something would change, and `--yes` answers for you.

### What is where

Everything is named `acme-app-stage-<stage>` and has the tags `project`, `kind` and `stage`. The
commands touch a stack only if it has the right ones, because the name alone can belong to something
else. So don't change these tags by hand.

| Part                                                                | Made by                             |
| ------------------------------------------------------------------- | ----------------------------------- |
| Function, address, role, logs (30 days) and database                | `up`, from `infra/stage.yaml`       |
| Database user `app` and its database `main`                         | `up`, because AWS can't create them |
| Role `acme-app-stage-<stage>-github`                                | `up`, only with `--github`          |
| CloudFront, its function and its cache policy                       | `up`, only with `--cloudfront`      |
| Secret `BETTER_AUTH_SECRET`, in Parameter Store                     | `up`, if it is missing              |
| Secret `ORIGIN_SECRET`, in Parameter Store                          | `up`, with CloudFront, if missing   |
| The function's variables and versions, and where its address points | `release`, `promote` and `back`     |
| The registry `acme-app-images`, one for all the stages              | `push`, from `infra/registry.yaml`  |

- **Settings** are in Parameter Store, as `/acme-app-stage-<stage>/<NAME>`. Add them as
  [above](#settings-and-secrets). The next release uses them, also one of the same image. `APP_ENV`,
  `RELEASE`, `BETTER_AUTH_URL` and the database come from the release.
- **The visitor's address** is the one that called the function, or with CloudFront the one that called
  CloudFront, because the release sets `TRUST_PROXY` for it. A setting with that name wins: see
  [what stands in front of the image](build.md#what-stands-in-front-of-the-image).
- **The database has no password and no VPC.** Its address is public, and it lets in only AWS
  identities with `rds-db:connect`. The function's role has it for the user `app` only. An
  administrator of the account always gets in.
- **The function keeps the history.** Each release is a version, and the description of the alias
  `live` lists the ones before it, up to ten.

### What a release does

1. Gets the image and runs its migrations from your machine, with a token for that database that lasts
   15 minutes. If they fail, the function doesn't change. As always, a migration must work with the
   version still running: see `docs/agents/database.md`.
2. Makes a version of the function with the image and today's settings, and asks that version for
   `/api/health`. Visitors still get the old one. If it isn't healthy within two minutes, the command
   fails and they never notice.
3. Points the address at it and asks again there, for 30 seconds. If it isn't healthy, the version from
   before comes back and the command fails.

With CloudFront, step 2 sends the secret of the version it asks, and step 3 asks CloudFront's address.
Step 2 then asks once more without the secret, and the version has to answer 403. An image that doesn't
know `ORIGIN_SECRET`, such as one built before the app had it, would answer to everyone: the command fails
and visitors never get it.

`promote` is a release of the image that another stage runs. `back` skips step 1: the database stays
as it is. It always leads to another image, and running it twice goes back twice. To go forward again,
release the digest. With CloudFront, `back` is refused when the image before this one fails the check
without the secret. Then it can't reach the older ones either: run one of them with
`pnpm aws release <stage> <digest>`. `pnpm aws stages` lists their digests.

When two releases meet on one stage, one of them stops with "Another release is running": visitors
get the image of the other one. Rarely both stop, and visitors keep what they had. Run the one you
want again when nothing else is running.

A release that stops or fails is not undone everywhere. It can leave its migrations in the database,
its image and variables on the function's `$LATEST`, and a version that nobody gets. Visitors don't see
them, and the next release replaces `$LATEST`. That is also true of an image that can't start.

### Letting GitHub release to a stage

Two commands, in this order, for a stage that exists:

```sh
pnpm aws up staging --github
pnpm aws github staging
```

**The first one adds a role to the stage.** It needs GitHub's sign-in provider in the account, and never
creates or changes it. It shows which repo and environment the role trusts, and asks. A later `up`
without `--github` keeps the role, and `down` deletes it with the stage. Run it again with `--github`
after you rename or transfer the repo.

The role accepts only this repo, only the environment with the stage's name, and only `main`: the same
two locks as [production](#what-keeps-other-branches-out). With it GitHub can:

- push images to the one registry, and read them
- change the code and the settings of the stage's function, make versions of it, call it, and choose
  which one visitors get
- read the stage's settings and secrets in Parameter Store
- connect to the stage's database as `app`, the user the migrations run as
- read the stage's stack

It can't change a stack or a permission, or touch another stage, production or the previews. Nor can it
read them, because who can read the function of a stage sees its secrets. So two commands don't work
with it:

- **`pnpm aws push`** also looks after the registry's stack. Use `pnpm aws push <file>`, which takes an
  image that `docker save` wrote.
- **`pnpm aws promote`** reads another stage. Run `pnpm aws running <stage>` in a job with the role of the
  first stage, and release the digest it gives in a job with the role of the second.

**The second one limits the GitHub environment `staging` to `main`**, reads the rule back, and stops if
it is missing. It changes no other environment. Then it saves the account number as a secret of that
environment. It refuses a stage called `preview` or `preview-pool`, because those environments are in
use already. Without the rule GitHub can't release to the stage: use `pnpm aws release` from a laptop.

**A stage called `production`** uses the environment that [today's production](#release) uses. Both let
in only `main`, and each has its own role. For this stage the second command differs:

- It sets the variable `PRODUCTION_STAGE` of the repo to `true`. That tells the workflows that the stage
  is there, because the environment alone doesn't. Delete it when you delete the stage:
  `gh variable delete PRODUCTION_STAGE`.
- If the repo already has an `AWS_ACCOUNT_ID`, it keeps that one, so both have to be in the same account.
- If the environment has other rules, such as required reviewers, check afterwards that they are still
  there.

`down` doesn't touch GitHub. After it, delete the environment too, but never `production` while today's
production uses it: `gh api -X DELETE 'repos/{owner}/{repo}/environments/staging'`.

### A release at every merge

`deploy-staging.yml` runs at every push to `main`, and by hand on `main`. One job builds the image
without AWS rights, and another puts it in the registry and releases it. The digest and the address are
in the run's summary. [Promote](#promoting-to-production) runs the same image on the stage `production`. Each
run builds again, so the same commit can get another digest.

- **Until `staging` exists, the run is green and skips both jobs.** One line says what to run. The
  workflow looks only at the GitHub environment, so create that last.
- **If the environment is there without `main` as its only branch, the run is red** and releases nothing.
  Run `pnpm aws github staging`.
- **Runs wait for each other.** After several merges only the newest waiting run stays, and the others
  show as cancelled. Each run takes `main` as it is when it starts, so staging ends on the last merge.
  Its summary says which commit it built.
- **Don't use "Re-run failed jobs" after another merge.** It keeps the old image, so it stops without
  releasing. It also cancels a run that waits, and then staging stays behind the last merge. To bring it
  there, start a new run: `gh workflow run deploy-staging.yml --ref main`.
- **If the migrations or the new version fail, the run is red** and visitors keep the image from before.

To create `staging` in a new project, in this order:

```sh
pnpm aws push                    # the registry and a first image
pnpm aws up staging              # the stage
pnpm aws up staging --github     # its role for GitHub
pnpm aws github staging          # the environment, only for main. Shows the rule it read back
gh workflow run deploy-staging.yml --ref main
```

Run the last one only when you don't merge something right after: the next merge releases too.

### Promoting to production

`promote.yml` releases to the stage `production` the digest that `staging` runs. It builds nothing. This
is not the production of [Release](#release), which stays as it is until a project moves it.

```sh
gh workflow run promote.yml --ref main
```

One job reads the digest with the role of `staging`, and the next one [releases it](#what-a-release-does)
with the role of `production`: its migrations, then the image, with all the checks. So no role reads the
stage of another. The summary shows the digest, the two stages and the address.

- **Until there is a stage `production`, the run is green** and one line says what to run. The workflow
  looks at the variable `PRODUCTION_STAGE`, which `pnpm aws github production` sets, and not at the
  environment, because today's production has that too. It must be exactly `true`, in lowercase.
- **Only `main` can promote**, with the same [two locks](#what-keeps-other-branches-out) on each stage.
- **Promotions wait for each other**, and none stops halfway. One started by hand reads `staging` when
  its turn comes. An automatic one brings the digest of its own run, and releases it also if someone
  ran `back` on `staging` or `production` meanwhile.
- **If the migrations or the new version fail, the run is red** and visitors keep the image from before.
- **Don't use "Re-run failed jobs".** It keeps the old digest, so it stops without releasing, and says
  which workflow to start instead.

**To go back**, first cancel the runs of `promote.yml` and `deploy-staging.yml` that still wait to
promote, or they would release over it. Let a release to `production` that has started finish. Then,
from a laptop: `pnpm aws back production`. No workflow does it. Then fix `main` before you promote
again, and if promotions start by themselves, before the next merge.

**To promote by itself** after every good release to `staging`, set this variable:

```sh
gh variable set AUTO_PROMOTE --body true      # to stop: gh variable delete AUTO_PROMOTE
```

Then the run of `deploy-staging.yml` also promotes, and exactly the image that it has just released,
also if `staging` runs a newer one by then. `true` counts in any letter case, such as `TRUE`. With any
other value, or none, it doesn't promote. The next merge waits until the promotion is done. No promotion
waits for `CI` on `main`, so without a [merge queue](landing.md#without-the-merge-queue) leave it off.

To create the stage in a project that has `staging`, in this order:

```sh
pnpm aws up production --cloudfront   # the stage
pnpm aws up production --github       # its role for GitHub
pnpm aws github production            # the environment, only for main, and the variable
gh workflow run promote.yml --ref main
```

### CloudFront in front of a stage

Without it the stage's address is the function's own, and anyone can call it. With it, the app answers
only to what comes through CloudFront. For a stage that exists:

```sh
pnpm aws up staging --cloudfront        # about four minutes. Shows the changes and asks
pnpm aws release staging sha256:…       # closes it. `up` prints this line with the digest it runs now
```

For a new stage, add `--cloudfront` to its first `up`. A later `up` without it keeps CloudFront, and `down`
deletes it with the stage. No command takes it away from a stage that stays.

**It is closed only after the next release.** Until then CloudFront's address opens the pages but refuses
sign-ins, the old address works as before, and `pnpm aws stages` says `pending`. The release can also be
the one of the next merge.

**Update your checkout before you run a `pnpm aws` command on such a stage.** An older one doesn't know
CloudFront: its `back` can put back a version from before it, which opens the stage to everyone.

After that release the address is a new one, `https://….cloudfront.net`, and the old one answers 403 to
everything. It doesn't send visitors to the new one. They sign in again there, and have to register
their passkeys again, because both belong to an address.

- **The secret** is `ORIGIN_SECRET` in the stage's Parameter Store. CloudFront adds it to every request, and
  the release gives it to the app. Who can read the stage's settings, its function or its distribution
  in AWS can read it, the stage's role for GitHub included. It is not in the outputs of the stack.
- **CloudFront keeps only `/assets/*`**, whose names have a hash of the content, for as long as the app
  says. It asks the app for everything else each time, pages included. So a release or a `back` shows
  at the next request, and nothing has to be invalidated.
- **`back` to a version from before CloudFront** would open the stage again. So its image gets a new
  version with today's settings, which takes about 15 seconds more.
- **An account has room for 20 such stages**, because each has a cache policy of its own. AWS can raise it.
- **The function's address still exists.** A caller who knows it gets 403 from the app before it touches
  the database, but each call still starts the function and costs as one.

**To change the secret**, for example because someone saw it, write a new one and give it to both sides.
Visitors get 403 from somewhere in the second command until the third one is done, about a minute:

```sh
aws ssm put-parameter --region eu-central-1 --type SecureString --overwrite \
  --name /acme-app-stage-staging/ORIGIN_SECRET --value "$(openssl rand -hex 32)"
pnpm aws up staging                     # CloudFront sends the new one
pnpm aws release staging sha256:…       # the app asks for the new one
```

Let no other release run before the second command is done. It would fail and go back, and visitors
would get 403 for the 30 seconds in between.

### Cost and the pause

Without requests the database pauses. Then a stage costs only its storage, $0.119 per GB and month.
Awake, the database costs $0.14 per capacity unit and hour, between 0.5 and 2 units,
plus $0.22 per million requests to its storage.
The registry costs $0.10 per GB and month.
CloudFront costs nothing without visitors. Each month the account has 1 TB, 10 million requests and 2
million calls of CloudFront functions for free, all its distributions together. After that, in Europe,
it is $0.085 per GB, $0.012 per 10,000 requests and $0.10 per million calls.
Prices of January 2027 in Frankfurt.

The pause comes about 12 minutes after the last request. AWS counts five minutes from the last open
connection, and an idle function keeps its own open for a while. The next request waits for the
database: 17 seconds when we measured it, and AWS says 30 or more after a day. The function may take
60, so the request is slow but works. Anyone who calls the public address wakes the database.

### Taking everything down

`pnpm aws down <stage>` deletes the database with its backups, the function, the logs, the role for
GitHub, CloudFront and the settings. It asks for the name of the stage, and takes about nine minutes, or
up to twelve with CloudFront. `staging` and `production` are protected: AWS refuses to delete their
database, and `down` refuses too unless you add `--even-staging` or `--even-production`.

The images stay, because other stages may use them. Nothing in the registry expires, so delete old
ones yourself, but never one that `pnpm aws stages` lists. Once no stage is left, delete the registry:

```sh
pnpm aws remove-registry
```

It shows how many images go with it, and asks for the name of the registry. It refuses:

- **while a stage uses it**: one that was created from it, whatever project it is of. Of this project's stages
  also one that runs an image from it, or can go back to one. It can't see that of another project's stage.
- **a registry of another repository**, by its tag `repository`. Without that tag it says that it can't
  tell whose the registry is, and asks even with `--yes`.

### Whose the registry is

A stage says which repository it is for, and a registry doesn't. So the command that starts a project from the
template gives the registry it makes the tag `repository`, with `<owner>/<repo>`. While there is no `staging`,
`--aws` stops at a registry with another repository in the tag, or without the tag: it could belong to another
project with the same name, and its newest image would become the first one of the stage.

`pnpm aws push` by hand doesn't know the tag. It shows a change of the registry, which takes the tag off, and
asks. The pushes of GitHub don't touch it.

- **With a `staging`**, nothing needs the tag any more: say yes.
- **Without one**, say no, and keep the tag by giving it again. Run `git pull` first: a clone from before the
  project had its name would push to the registry of the template.

  ```sh
  STAGE_TAGS=repository=<owner>/<repo> pnpm aws push
  ```

  The same command puts it back on a registry of yours that has lost it. Then run the one that starts a
  project again.

### What is missing

- **Without `--cloudfront` nothing stands in front of the address.** Anyone can call the function directly.
  Use only test data on such a stage.
- **With CloudFront the address is still public.** Anyone who has it can open the app, sign up and wake the
  database. There is no firewall (WAF), and no domain of our own.
- **The limit on sign-in attempts counts in the memory of each running copy of the function.** It counts per
  visitor, and a caller can't choose the address it counts by. But when Lambda runs several copies, each one
  starts from zero, and so does a new one.
- **Telemetry can get lost.** Lambda stops the app as soon as a response ends, and the image sends its
  logs, traces and metrics later. The log lines in CloudWatch are not affected.
- **The app owns its database**, the table that lists the migrations included, because the migrations
  run as the same user. Someone who takes over the app can change or drop every table.
- **`BETTER_AUTH_SECRET` and `ORIGIN_SECRET` are readable in the function's variables**, and in those of
  every version, for whoever can read functions in the account. Production does the same today.
- **The token for the migrations is visible in `docker inspect`** on your machine while they run. It
  opens only that database, and for 15 minutes.
- No workflow puts the image from before back. A person does it with `pnpm aws back`.
- The database keeps backups for one day, the default, and there is no alarm.

### Trying a change to the stages

One command tries all of it on a stage of its own and removes everything afterwards, in about 20 minutes.
It needs AWS access, Docker and no uncommitted changes:

```sh
pnpm aws trial night-<name>
```

The name must start with `night-`, because the command deletes the stage and its registry. So it can never
touch `staging` or `production`. Don't give that prefix to a stage you want to keep. In order, it:

1. looks for an earlier trial with the same name that stopped halfway, says what it finds and removes it
2. builds the image from the commit and puts it in a registry of its own,
   `acme-app-stage-night-<name>-images`
3. creates the stage behind CloudFront, releases the image and checks it
4. releases a second image, which is the same app with another digest, and checks it
5. goes back to the first image and checks it again
6. removes the stage and the registry, and looks for anything left by name and by tag, in Frankfurt and in
   `us-east-1`, where CloudFront's parts are

Each check wants the page and `/api/health` through CloudFront, a 403 from the function's own address, a
sign-in, and the digest that was released. The first one signs up, so the later ones also show that the
data is still there. When a step fails, step 6 still happens, and then the command fails. It ends with a
table of how long everything took. When the command itself is stopped, with Ctrl-C for example, nothing is
removed: run it again with the same name.

Two trials at once need two names: the second would take the first for a stopped one and remove it. It
stops, and removes nothing, if the stage or the registry isn't from a trial of this repository.

To try something by hand instead, `STAGE_REGISTRY=<name>-images` uses another registry, and
`STAGE_TAGS=key=value` adds tags to everything, so you can find what you made. Set both for every command,
`down` and `remove-registry` included.

### The trial every night

`nightly.yml` runs the same trial on `main` every night, with the stage `night-main`. A red night says that
the template got worse before a project finds out. Until the project has the role for it, the run is green
and one line says what to run.

```sh
pnpm aws nightly                            # create the role, and the environment that may use it
gh workflow run nightly.yml --ref main      # don't wait for the night
pnpm aws nightly --off                      # take both away again
```

The first one shows what it creates and asks. It needs GitHub's sign-in provider in the account, like
[the role of a stage](#letting-github-release-to-a-stage), and admin rights on the repo. Run it again after
a change to `infra/nightly.yaml`. In an account that never had an Aurora database, run a trial from a
laptop first: AWS then creates a role of its own for RDS, and this one may not.

**What a green night proves:** on a real account, the image of `main` builds, a stage is born from nothing
behind CloudFront, its migrations run, a release and a way back work, visitors can sign up and in, nobody
gets around CloudFront, and removing it leaves nothing.

**What it doesn't prove:** a change to a stage that already exists, a migration on a database with data,
the role that releases to `staging`, [promotions](#promoting-to-production), the previews and today's
production, emails, passkeys, or how the app behaves with many visitors.

**What it costs in time:** about 20 minutes, or 30 when it first removes what an earlier one left. Creating
the stage takes about 5 of them, and removing it 10 to 13, because CloudFront and the database are slow to
go. Runs wait for each other, and a trial that hangs is stopped after 110 minutes.

**On a red night**, read the table in the run's summary: it names the step, and the reason is below it.
Without a table the trial didn't start, or GitHub stopped it: the reason is in the log of the red job.

- **The failed step is one of the trial**: `main` has a problem, or AWS had one. Start the workflow again.
  If it is red again, run `pnpm aws trial night-<name>` on your machine at that commit.
- **"Remove …" or "Look for anything left" failed, or the run was stopped**: something is still on AWS, and
  costs money. The next run first removes the stage, its settings and the registry. Or do it now, when no
  trial runs:

  ```sh
  pnpm aws down night-main
  STAGE_REGISTRY=acme-app-stage-night-main-images pnpm aws remove-registry
  ```

  Neither removes anything else that is there without its stack, such as a log group. The run names it and
  stays red until you delete it by hand.

- **"no trial made it" or "belongs to another repository"**: something else has the name. Nothing was
  touched. Look at whose it is before you delete it.

#### What the role may do

The role `acme-app-nightly-github` accepts only this repo, only the environment `nightly`, and only `main`,
with the same [two locks](#what-keeps-other-branches-out). It can create, change and delete stacks,
registries, databases, functions, logs, settings and roles whose name starts with
`acme-app-stage-night-`. Nothing else on AWS lets it in: not `staging`, `production`, the previews, or itself.

- **No role with a path**, such as `role/acme-app-stage-night-x/anything`. Its name is only the last part, so a
  rule refuses all of them.
- **It can't get more rights.** It can create a role only with the boundary `acme-app-nightly-boundary`,
  which allows what a stage's function has today, on trials alone: write its logs, and connect to its
  database as `app`. It can't change that boundary, and can give a role only to a function.
- **Databases and distributions** have an id where others have a name, so AWS looks at a tag. On a database
  it is the name of the stack, which nobody can write by hand. CloudFront doesn't get that one, so there it
  is the tags `project` and `trial`. The role can put tags only on what a trial's stack makes.
- **Cache policies** have neither. The role can create and delete them only through CloudFormation, in a
  stack with a trial's name, and it can't bring an existing one into such a stack.
- **It can read a little of everything**, to look for what is left: the names and tags of what is in the
  account, log groups, databases with their snapshots and backups, and cache policies. No secrets are in there.

`pnpm aws nightly --off` refuses while a trial is there, because its function still uses the boundary.

## Changing the AWS setup

`infra/template.yaml` holds what exists once: storage, production and the roles for GitHub. No
workflow applies it. Change it in a PR, and after the merge run `pnpm aws setup`, which shows the
changes and asks. All commands are in `scripts/aws.ts`.

AWS allows 20 databases in the region: production, the spare and about 18 previews.
