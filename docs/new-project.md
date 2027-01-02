# Starting a project from this template

One command makes the repository, gives it your product's name and sets up GitHub. Delete this file from
the new project when you are done.

## 1. Run it

You need [Node, pnpm and bun](../README.md#getting-started), and [gh](https://cli.github.com) signed in
with `gh auth login`. Run it in an up-to-date clone of the template, not in the new project:

```sh
git clone https://github.com/GELLIFY/acme-app.git && cd acme-app
pnpm new:project GELLIFY/my-product "My Product" @GELLIFY/my-team "What it does and who uses it."
```

The four arguments are the repository to create, the product's name, its code owner and one sentence about
it. The code owner, a person or a team, must already exist. The repository is private unless you add
`--public`, and its clone goes next to the template's unless you add `--folder <path>`.

It shows what it will do and asks before the first change. Then, in a few minutes, it:

1. creates the repository and clones it;
2. turns off the three workflows that need AWS: `deploy-preview.yml`, `deploy-production.yml` and
   `preview-pool.yml`;
3. renames the project, runs `pnpm check`, pushes to `main` and waits for `CI`;
4. creates the labels `preview` and `ready-for-dev`;
5. on a public repository, lets `Gate guard` run and turns on private vulnerability reporting;
6. puts the rules of `.github/rulesets/main.json` on `main`, without what the repository can't have.

On a private repo on the Free plan GitHub refuses the last one, and the command goes on: see
[below](#when-github-refuses-a-step).

At the end each step is `done`, `already done`, `skipped` or `refused`, with the reason, and a list says
what is left to you.

**If it stops, fix what it says and run the same command again.** It goes on from there, and changes nothing
that is already in place. It refuses a repository that it didn't start.

### With a staging on AWS

Add `--aws`, now or later with the same command. You need Docker, the
[sign-in provider of GitHub](#3-connect-it-to-aws) in the account, and this in your shell:

```sh
export AWS_PROFILE=<profile>
export AWS_ACCOUNT_ID=<account number>
```

It puts a first image in the registry, shows the plan of the stage `staging` and asks once more, because
from there on it [costs](agents/aws.md#cost-and-the-pause). Then it lets GitHub release to it: the next merge
is the first release. It doesn't touch production or the previews. Without `--aws` it makes no call to AWS.

## 2. What it leaves to you

The command lists only what your project still needs, each with its command or its page:

- **Write access for the code owner**, if it has none. GitHub ignores a code owner that can't write.
- **The Claude plugin**, once per clone. In the cloud, add it to your account at
  [claude.ai/customize/plugins](https://claude.ai/customize/plugins): installing it on your computer
  doesn't carry over.
- **The secrets** in your `.env`, and the key for emails of each environment on AWS.
- **The sender of the emails**, whose domain has to be verified in Resend.
- **A first small pull request**, for example the one that deletes this file. Every check must be green or
  skipped. Add what matters most in your product to `REVIEW.md` too: `/code-review` follows it.

Good to know:

- Database tables keep the `acme_` prefix.
- `pnpm install` may end with "Packages awaiting approval". Nothing is missing: some packages offer skills
  for coding agents. Don't approve them now, because that would change `pnpm-workspace.yaml`.
- If Renovate is installed in your organization, it opens an issue, "Dependency Dashboard". Leave it open.
  Renovate can merge by itself the updates with `automerge` in `renovate.json`, once the checks pass. In a
  private repo without Code Security `Dependency review` is skipped, so nobody looks for known
  vulnerabilities in those first: if you don't want that, set `automerge` to `false` there.
- Every Monday `Audit`, in the workflow `Security`, fails if a package has a known serious vulnerability,
  also one that came with the template. It blocks no pull request. Update the package.

### When GitHub refuses a step

- **The rules for `main`, on a private repo on the Free plan.** GitHub has no rules, no merge queue, no
  auto-merge and no reviews from code owners there. Nothing stops a merge without checks, and `pnpm land` only
  says that the queue is off. Agree in the team that a person merges each pull request on GitHub, only when
  every check is green or skipped, and then looks at `CI` on `main`:
  [Without the merge queue](agents/landing.md#without-the-merge-queue). After a move to a paid plan, run the
  command again.
- **The merge queue.** A private repo needs Enterprise Cloud for it, and a repo of a person can't have it.
  The other rules are on: GitHub waits for the required checks, and a person merges.
- **The policy for `Gate guard`, on a public repo.** GitHub blocks `pull_request_target` in public repos by
  default, and `gate-guard.yml` needs it. In **Settings → Actions → Policies**, add a policy for
  `.github/workflows/gate-guard.yml` only, with the events `pull_request_target` and `merge_group`. It lists
  everything that is allowed, so without `merge_group` the check doesn't answer in the merge queue. Until
  then no pull request can pass the rules. Why GitHub blocks the first event, and what makes it safe:
  [Securely using pull_request_target](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).

## 3. Connect it to AWS

This is for production and the previews, and you can do it later. Until then leave the three workflows off.
For a `staging` alone, see [above](#with-a-staging-on-aws).

You need an AWS account where the GitHub sign-in provider (`token.actions.githubusercontent.com`)
exists, a signed-in AWS CLI profile with admin rights, and admin rights on the GitHub repo.

```sh
export AWS_PROFILE=<profile>
export AWS_ACCOUNT_ID=<account number>
pnpm aws github
pnpm aws setup    # shows what it will create, and asks
```

The first command lets only `main` into production on GitHub, and checks that GitHub kept the rule.
The second creates the AWS role, which also accepts only `main`. If the first one fails, stop and read
"When GitHub refuses its lock" in `docs/agents/aws.md`.

**On a private repo on the Free plan, rely on the AWS role.** GitHub's rules worked there on
2027-01-01, but GitHub doesn't promise them. And nothing stops a direct push to `main`, which can then
be released. If that isn't enough, get GitHub Team or Enterprise first. Nobody has released from such
a repo yet: if the first release can't sign in, AWS is refusing `main` too, which is safe but releases
nothing. Details: "What keeps other branches out" in `docs/agents/aws.md`.

The second command also asks GitHub how the repo names itself when it signs in. Run it again if you
rename or transfer the repo, or AWS refuses the workflows. To set the name yourself, use
`GITHUB_SUBJECT`.

Then add the secrets, see `docs/agents/aws.md`. Production is released only by hand. Turn on the two
workflows that run on `main`, and start the first release. When it ends, `Preview pool` prepares the
first preview environment:

```sh
gh workflow enable deploy-production.yml
gh workflow enable preview-pool.yml
gh workflow run deploy-production.yml --ref main
```

Until the project has a `staging`, `Deploy staging` is green and does nothing. What it does then: "A release
at every merge" in `docs/agents/aws.md`.

When `Preview pool` is green, turn previews on with `gh workflow enable deploy-preview.yml`. If `main` has
its rules, add `Preview needed` and `Deploy preview` to their required checks, see below.

## 4. Protect `main`

`.github/rulesets/main.json` holds the rules for `main`: a pull request without approvals, the merge queue,
the required checks, no force push and no deletion. Nobody can bypass them. The command creates them once and
never changes them afterwards:

- **A workflow that is off never reports**, and a required check that never reports blocks every pull
  request. So while `deploy-preview.yml` is off, the rules don't ask for `Preview needed` and
  `Deploy preview`. Add them in **Settings → Rules → Rulesets** when you turn it on.
- **GitHub doesn't read the file from the repo.** After a change, update the ruleset too. The command says
  where the two differ.
- If `main` also has an old rule in **Settings → Branches**, delete it once the ruleset is on, because
  GitHub applies both.
