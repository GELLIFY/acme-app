# Starting a project from this template

Delete this file when you are done.

## 1. Name it

Create the repo with **Use this template** on GitHub, clone it, then run this with your product's
name, its code owner and one sentence about it:

```sh
pnpm install
pnpm init:project "My Product" @GELLIFY/my-team "What it does and who uses it."
```

The code owner must have write access to the repo. GitHub asks them for a review, but doesn't wait
for it. The script changes the name, then removes itself. Look at the diff, commit and push it.

It leaves two things to you: emails need a sender address verified in Resend, and database
tables keep the `acme_` prefix.

## 2. Connect it to AWS

You need an AWS account where the GitHub sign-in provider (`token.actions.githubusercontent.com`)
exists, a signed-in AWS CLI profile with admin rights, and admin rights on the GitHub repo.

**A private repo on GitHub's Free plan has one lock instead of two.** AWS refuses a release from
another branch, but GitHub can't, and nothing stops a direct push to `main`. If that isn't enough,
get GitHub Team or Enterprise first. Nobody has tried this case yet: if the first release can't sign
in, AWS is refusing `main` too, which is safe but releases nothing. Run the commands below as an
owner of the organization, after `gh auth refresh -s admin:org`, so that the first one can see the
plan. Details: "What keeps other branches out" in `docs/agents/aws.md`.

```sh
export AWS_PROFILE=<profile>
export AWS_ACCOUNT_ID=<account number>
pnpm aws github
pnpm aws setup    # shows what it will create, and asks
```

The first command lets only `main` into production on GitHub, where the plan allows it. The second
creates the AWS role, which also accepts only `main`. If the first one fails, stop there. After a
move to a paid plan, run the first one again to get GitHub's lock too.

The second also asks GitHub how the repo names itself when it signs in. Run it again if you rename
or transfer the repo, or AWS refuses the workflows. To set the name yourself, use `GITHUB_SUBJECT`.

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

`.github/rulesets/main.json` holds the rules for `main`: a pull request without approvals, the
merge queue, the required checks, no force push and no deletion. Nobody can bypass them, so get
these ready first:

1. **The `preview` label** from step 2.
2. **On a public repo, the Actions policy for `Gate guard`.** GitHub blocks `pull_request_target`
   in public repos by default, and `gate-guard.yml` needs it. In **Settings → Actions → Policies**,
   add a policy for `.github/workflows/gate-guard.yml` only, with the events `pull_request_target`
   and `merge_group`. It lists everything that is allowed, so without `merge_group` the check
   doesn't answer in the queue. Why GitHub blocks the first one, and what makes it safe: [Securely using pull_request_target](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).
3. **`deploy-preview.yml`.** A workflow that is off never reports, and a required check that never
   reports blocks every pull request. Without AWS, choose one:
   - Turn it on again with `gh workflow enable deploy-preview.yml`. Pull requests that need no
     preview pass. One that needs it, such as a migration, fails until AWS is connected.
   - Leave it off, and delete `Preview needed` and `Deploy preview` from the ruleset file. Put
     them back when you connect AWS.
4. **A first pull request** where every check in the ruleset file passes or is skipped.

Then create the ruleset, as an admin of the repo:

```sh
gh api --method POST 'repos/{owner}/{repo}/rulesets' --input .github/rulesets/main.json
```

Or import the file in **Settings → Rules → Rulesets → New ruleset → Import a ruleset**. GitHub
doesn't read it from the repo: after a change, update the ruleset too. If `main` also has an old
rule in **Settings → Branches**, delete it once the ruleset is on, because GitHub applies both.

**Private repos can't have these rules while GELLIFY is on GitHub's Free plan**, and the merge
queue in a private repo needs Enterprise Cloud (`Dependency review` also needs GitHub Code
Security). Until then, checks still run but nothing stops a merge without them, and `pnpm land`
only says that the queue is off. Agree in the team that a person merges each pull request on GitHub,
and only with green checks: "Without the merge queue" in `docs/agents/landing.md`.

## 4. Set up Claude

- **On your computer:** run `claude plugin install mattpocock-skills@claude-plugins-official --scope project`
  once per clone.
- **In the cloud:** add the same plugin to your account at
  [claude.ai/customize/plugins](https://claude.ai/customize/plugins). Installing it on your
  computer doesn't carry over.
- **To deliver issues with agents:** create the label `ready-for-dev`, see
  `docs/agents/delivering.md`. On a public repo, also turn on private vulnerability reporting, because
  that is where Claude sends you with a security hole:
  `gh api --method PUT 'repos/{owner}/{repo}/private-vulnerability-reporting'`.
- **After committing, before pushing:** run `/code-review` and fix what holds up. It follows
  `REVIEW.md`, so add what matters most in your product there.
