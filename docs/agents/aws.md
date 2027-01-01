# AWS

CloudFront serves the pages from S3 and sends `/api` to a Lambda function, which uses an Aurora DSQL
database. Every environment has its own four, in Frankfurt. Why: `docs/adr/0003-aws.md`.

| Event            | Workflow                  | What happens                                            |
| ---------------- | ------------------------- | ------------------------------------------------------- |
| Push or label    | `deploy-preview.yml`      | Updates the PR's environment, if the PR needs a preview |
| Started by hand  | `deploy-production.yml`   | Checks, then goes live. Goes back by itself if it fails |
| Started by hand  | `rollback-production.yml` | Puts an earlier release back                            |
| PR closed, daily | `preview-pool.yml`        | Deletes old environments and keeps one ready            |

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

A merge to `main` releases nothing. To release, run **Deploy production** in GitHub on `main`, or:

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
| Works for           | Public repos, private on a paid plan | Every plan. Private on Free: untested |
| Who could remove it | An admin of the repo                 | An admin of the AWS account           |

The preview pool has the same two. The workflow also stops at once on another branch, but only to
save time, because a branch can change its own copy of the file.

**GitHub's lock** exists for every public repo. A private one needs GitHub Pro, Team or Enterprise,
and for an organization that means Team or Enterprise
([GitHub's documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#deployment-branches-and-tags)).
A public repo that becomes private on the Free plan keeps its rules, but GitHub
[ignores them](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
For a private repo of an organization on the Free plan, `pnpm aws github` skips the rules and says
so. To see the plan it needs an owner of the organization, signed in with a scope that `gh` doesn't
ask for by default: `gh auth refresh -s admin:org`. When it can't see the plan, and for a private
repo of a personal account, it tries the rules and stops if GitHub refuses one. A run without errors
doesn't prove that GitHub applies them, so check the plan itself.

Before you make a connected public repo private on the Free plan, check that AWS's lock is in force,
as below.

**AWS's lock** reads the branch from the token GitHub signs. The token's `sub` can't show it: for a
job with an environment it [names only the environment](https://docs.github.com/en/actions/reference/security/oidc#filtering-for-a-specific-environment).
So the role also checks `ref`, which AWS
[supports since February 2026](https://aws.amazon.com/about-aws/whats-new/2026/01/aws-sts-supports-validation-identity-provider-claims/)
([all the keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html#condition-keys-wif)).
It needs no setting on GitHub. Nobody has tried it on a private repo on the Free plan. If GitHub
leaves the environment out of the token there, AWS refuses every sign-in, also from `main`: safe, but
nothing can be released.

Neither lock protects `main` itself. A private repo on the Free plan can't have rules for `main`, so
there anyone with write access can push to it and release. The `github-preview` role checks no
branch, because it runs the code of pull requests and whoever can push a branch can open one.

#### Getting AWS's lock in an older project

Take the new `infra/template.yaml` and `scripts/aws/setup.ts`, then run `pnpm aws setup`. Before the
question it shows the name of the repo that the roles trust, and the changes. For this update they
are exactly two, `Modify` for `GitHubPool` and for `GitHubProduction`. Answer no if you see:

- **`GitHubPreview`**: the name of the repo changed, and with a wrong one AWS refuses every workflow.
  It is expected only after you renamed or transferred the repo.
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
3. Only if you want to see production's role sign in without a release: run `pnpm aws releases`, copy
   the **full id** of the line marked `<- live`, such as `1a2b3c4-mabc1234`, and give it to **Roll back
   production** on `main`. It must sign in, then fail with "already live". Don't leave it empty and
   don't give only the commit: empty always goes back a release, and a commit that was deployed twice
   can switch production to its other release. Don't do it while a release is running.

## Rollback

Run **Roll back production** in GitHub. Empty means the release before the current one. Then revert
the change on `main`, or the next release brings it back. The database stays as it is.

In an emergency, from a laptop with AWS access:

```sh
pnpm aws releases
pnpm rollback            # or: pnpm rollback <commit>
```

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

## Changing the AWS setup

`infra/template.yaml` holds what exists once: storage, production and the roles for GitHub. No
workflow applies it. Change it in a PR, and after the merge run `pnpm aws setup`, which shows the
changes and asks. All commands are in `scripts/aws.ts`.

AWS allows 20 databases in the region: production, the spare and about 18 previews.
