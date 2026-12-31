# Starting a project from this template

Delete this file when you are done.

## 1. Name it

Create the repo with **Use this template** on GitHub, clone it, then run this with your product's
name, its code owner and one sentence about it:

```sh
pnpm install
pnpm init:project "My Product" @GELLIFY/my-team "What it does and who uses it."
```

The code owner must have write access to the repo. Use a GitHub team with at least two people,
because nobody can approve their own pull request. The script changes the name, then removes
itself. Look at the diff, commit and push it.

It leaves two things to you: emails need a sender address verified in Resend, and database
tables keep the `acme_` prefix.

## 2. Connect it to AWS

You need an AWS account where the GitHub sign-in provider (`token.actions.githubusercontent.com`)
exists, a signed-in AWS CLI profile with admin rights, and admin rights on the GitHub repo.

**A private repo also needs GitHub Team or Enterprise.** On the Free plan GitHub can't keep other
branches out of production. Until the repo has such a plan, skip both commands below and turn the
workflows off. Check the plan itself: `pnpm aws github` stops if GitHub refuses the rule, but a run
without errors doesn't prove that GitHub applies it. Details and GitHub's documentation: "What keeps
other branches out" in `docs/agents/aws.md`.

```sh
export AWS_PROFILE=<profile>
export AWS_ACCOUNT_ID=<account number>
pnpm aws github
pnpm aws setup    # shows what it will create, and asks
```

Keep this order. The first command lets only `main` into production, and the second creates the AWS
role that trusts it. If the first one fails, stop there.

GitHub gives repos made after July 2026 a longer name when they sign in. For those, run the setup
with `GITHUB_SUBJECT=repo:<owner>@<owner id>/<repo>@<repo id>`.

Then add the secrets, see `docs/agents/aws.md`. Production is released only by hand. Start the
first release, which also prepares the first preview environment when it ends:

```sh
gh workflow run deploy-production.yml --ref main
```

Create the label that asks for a preview, because a new repo doesn't have it:

```sh
gh label create preview --description "Deploy a preview of this pull request on AWS"
```

Until AWS is connected, turn the workflows off:

```sh
gh workflow disable deploy-preview.yml
gh workflow disable deploy-production.yml
gh workflow disable preview-pool.yml
```

Turn them on again with `gh workflow enable`. GitHub keeps a workflow off even when its file changes.

## 3. Protect `main`

In the GitHub repo, open **Settings → Branches** and add a rule for `main`:

- Require a pull request, with one approval and a review from code owners. Dismiss approvals
  when new commits are pushed.
- Require the checks `Lint`, `Typecheck`, `Test` and `Build`. GitHub lists them only after they
  have passed once, so open a first pull request and wait for CI. Pick these exact names, not
  the ones that start with `Code quality /`.
- Require conversations to be resolved.

**Private repos can't have these rules while GELLIFY is on GitHub's Free plan.** Checks still run
there, but nothing stops a merge without them. Agree in the team to merge only with green checks
and an approval.

## 4. Set up Claude

- **On your computer:** run `claude plugin install mattpocock-skills@claude-plugins-official --scope project`
  once per clone.
- **In the cloud:** add the same plugin to your account at
  [claude.ai/customize/plugins](https://claude.ai/customize/plugins). Installing it on your
  computer doesn't carry over.
- **After committing, before pushing:** run `/code-review` and fix what holds up. It follows
  `REVIEW.md`, so add what matters most in your product there.
