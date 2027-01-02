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
`--public`, and its clone goes next to the template's unless you add `--folder <path>`. The product's name
starts with a letter, and not with "AWS" or "SSM", because it also names everything on AWS.

It shows what it will do and asks before the first change. Then, in a few minutes, it:

1. creates the repository;
2. turns off the two workflows that need AWS and start by themselves: `deploy-preview.yml` and
   `preview-pool.yml`;
3. renames the project in a fresh clone that it deletes afterwards, runs `pnpm check`, pushes to `main`,
   makes your clone and waits for `CI`;
4. creates the labels `preview` and `ready-for-dev`;
5. on a public repository, lets `Gate guard` run and turns on private vulnerability reporting;
6. puts the rules of `.github/rulesets/main.json` on `main`, without what the repository can't have.

On a private repo on the Free plan GitHub refuses the last one, and the command goes on: see
[below](#when-github-refuses-a-step).

At the end each step is `done`, `already done`, `skipped` or `refused`, with the reason, and a list says
what is left to you.

**If it stops, fix what it says and run the same command again.** It goes on from there, and changes nothing
that is already in place. If the clone is there already, it stays exactly as it is: nothing in it is pushed,
and you get the new name with `git pull`. If its packages aren't all there, for example because the run stopped
while it installed them, the list at the end says so.

A repository that is there already must come from this template, and its `package.json` must have either the
template's name or the one you ask for. Otherwise the command stops. It can't tell who made the repository:
one that you made by hand from the template and never named gets its name too. The plan says "it is there", so
read it before you type yes. If `main` has the name already, but another code owner or sentence, the command
says so and leaves them.

### With a staging on AWS

Add `--aws`, now or later with the same command. You need Docker, the
[sign-in provider of GitHub](#3-connect-it-to-aws) in the account, and this in your shell:

```sh
export AWS_PROFILE=<profile>
export AWS_ACCOUNT_ID=<account number>
```

Before it asks, it looks for a stage and a registry with your product's name. If they belong to another
repository, or a registry doesn't say whose it is, it stops and nothing is created. The command marks the
registry it makes with a tag, see [Whose the registry is](agents/aws.md#whose-the-registry-is). It also stops at
a stage that failed or that AWS is still changing, and says what to do.

It puts a first image in the registry, shows the plan of the stage `staging` and asks once more, because
from there on it [costs](agents/aws.md#cost-and-the-pause). Then it lets GitHub release to it: the next merge
is the first release. It makes no [production](#production) and no previews. Without
`--aws` it makes no call to AWS.

## 2. What it leaves to you

At the end the command prints a list, each entry with its command or its page. It looks at the code owner,
the packages, the plugin, `.env`, the sender, this file and staging, and leaves out what is in place. It
can't see everything: without `--aws` it doesn't know if staging has its key for emails, so it lists the key
anyway. It says nothing about production and the previews, see [the next section](#3-connect-it-to-aws).

- **Write access for the code owner**, if it has none. GitHub ignores a code owner that can't write.
- **The Claude plugin**, once per clone. In the cloud, add it to your account at
  [claude.ai/customize/plugins](https://claude.ai/customize/plugins): installing it on your computer
  doesn't carry over.
- **The secrets** in your `.env`, and the key for emails of staging.
- **The sender of the emails**, whose domain has to be verified in Resend.
- **A first small pull request**, for example the one that deletes this file. Every check must be green or
  skipped.

Good to know:

- Add what matters most in your product to `REVIEW.md`: `/code-review` follows it.
- Database tables keep the `acme_` prefix.
- `pnpm install` may end with "Packages awaiting approval". Nothing is missing: some packages offer skills
  for coding agents. Don't approve them now, because that would change `pnpm-workspace.yaml`.
- If Renovate is installed in your organization, it opens an issue, "Dependency Dashboard". Leave it open.
  Renovate can merge by itself the updates with `automerge` in `renovate.json`, once the checks pass. In a
  private repo without Code Security `Dependency review` is skipped, so nobody looks for known
  vulnerabilities in those first: if you don't want that, set `automerge` to `false` there.
- Every Monday `Audit`, in the workflow `Security`, fails if a package has a known serious vulnerability,
  also one that came with the template. It blocks no pull request. Update the package.
- A new project has the weekly numbers on its delivery from the start, with nothing to set up: every Monday
  the workflow `Measures` puts them on the page of its run. See [Measures](agents/measures.md).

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

Staging, production and the previews are separate, and you can add each one later. You need an AWS account
where the GitHub sign-in provider (`token.actions.githubusercontent.com`) exists, a signed-in AWS CLI
profile with admin rights, and admin rights on the GitHub repo. Run the commands in the clone of your
project, with this in your shell:

```sh
export AWS_PROFILE=<profile>
export AWS_ACCOUNT_ID=<account number>
```

Every command that changes AWS shows what it will do, and asks.

**On a private repo on the Free plan, rely on the AWS roles.** Only `main` can release: GitHub's rules
say so, and the roles on AWS too. GitHub's rules worked there on 2027-01-01, but GitHub doesn't promise
them. And nothing stops a direct push to `main`, which is then released to `staging`. If that isn't
enough, get GitHub Team or Enterprise first. Details: "What keeps other branches out" in
`docs/agents/aws.md`.

Run the commands again if you rename or transfer the repo, or AWS refuses the workflows.

### Staging

Use [`--aws`](#with-a-staging-on-aws). Until the project has a `staging`, `Deploy staging` is green and does
nothing. What it does then: "A release at every merge" in `docs/agents/aws.md`.

### Production

Production is a stage too, and runs the image that `staging` runs. Once `staging` has its first release:

```sh
pnpm aws up production --github --cloudfront   # the stage, with its database and a role for GitHub
pnpm aws github production                     # the environment, only for main
gh workflow run promote.yml --ref main         # the first release
```

Its secrets are its own: see "Settings and secrets" in `docs/agents/aws.md`. Later releases are the last
command again. To go back: `pnpm aws back production`.

### Previews

```sh
pnpm aws github
pnpm aws setup
```

The first command limits the environments of the previews on GitHub, and checks that GitHub kept the rules.
If it fails, stop and read "When GitHub refuses its lock" in `docs/agents/aws.md`. The second creates what
the previews share. It asks GitHub how the repo names itself when it signs in. To set the name yourself,
use `GITHUB_SUBJECT`.

Then let the pool prepare the first preview environment, which takes some minutes:

```sh
gh workflow enable preview-pool.yml
gh workflow run preview-pool.yml --ref main
```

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
- **By hand**, if the command didn't create them: take out of the file what the repository can't have, the
  rule `merge_queue` where there is no queue and the two checks above while previews are off. Then import it
  in **Settings → Rules → Rulesets → New ruleset → Import a ruleset**, or run this in the clone. Don't
  commit the shorter file:

  ```sh
  gh api --method POST 'repos/{owner}/{repo}/rulesets' --input .github/rulesets/main.json
  ```

- **The merge queue later**, for example after a move to a plan that has it. The command leaves a ruleset
  without a queue as it is, so an admin adds it: **Settings → Rules → Rulesets**, open the ruleset, turn on
  **Require merge queue** and copy the values of `merge_queue` from the file. On a public repository `Gate guard`
  also needs its policy to allow `merge_group`, see [above](#when-github-refuses-a-step).
- If `main` also has an old rule in **Settings → Branches**, delete it once the ruleset is on, because
  GitHub applies both.
