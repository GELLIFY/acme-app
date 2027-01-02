# Starting a project from this template

Delete this file when you are done.

**Private repo on GitHub's Free plan?** That is the usual case, and GitHub has less there: no rules
for `main`, no merge queue, no auto-merge, no reviews asked from code owners, and no
`Dependency review` without GitHub Code Security. Follow sections 1, 2, 3 and 5, and skip 4.

## 1. Name it

Create the repo with **Use this template** on GitHub and clone it. AWS isn't connected yet, so before
your first push turn off the three workflows that need it:

```sh
gh workflow disable deploy-preview.yml
gh workflow disable deploy-production.yml
gh workflow disable preview-pool.yml
```

GitHub keeps a workflow off even when its file changes. Section 3 turns them on again.

The code owner, a person or a team, must already exist and have write access to the repo. Then run
this with your product's name, its code owner and one sentence about it:

```sh
pnpm install
pnpm init:project "My Product" @GELLIFY/my-team "What it does and who uses it."
```

- `pnpm install` may end with "Packages awaiting approval". Nothing is missing: some packages offer
  skills for coding agents, and the project works without them. Don't approve them now, because
  that would change `pnpm-workspace.yaml`.
- `pnpm init:project` changes the name, then removes itself. If it warns about the code owner, fix
  that on GitHub, or correct `.github/CODEOWNERS`.

Look at the diff, run `pnpm check`, then commit and push it **directly to `main`, before anything
else**. A new repo has no rules yet, so GitHub accepts it. In one pull request it would fail
`Gate guard`, which refuses checks and product together, and this touches both. If `main` already has
rules, make two pull requests: one with `.github/`, `.claude/`, `AGENTS.md` and what else
`Gate guard` lists as checks, one with the rest.

The push starts `CI` on `main`. It must be green before you go on.

It leaves two things to you: emails need a sender address verified in Resend, and database
tables keep the `acme_` prefix.

## 2. Open a first pull request

**On a public repo, first allow `Gate guard`.** GitHub blocks `pull_request_target` in public repos by
default, and `gate-guard.yml` needs it. In **Settings → Actions → Policies**, add a policy for
`.github/workflows/gate-guard.yml` only, with the events `pull_request_target` and `merge_group`. It
lists everything that is allowed, so without `merge_group` the check doesn't answer in the merge
queue. Why GitHub blocks the first one, and what makes it safe: [Securely using pull_request_target](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target).

Then open a small pull request, for example one that changes only a file in `docs/`. Every check must
be green or skipped. In a private repo without Code Security, `Dependency review` is skipped.

If Renovate is installed in your organization, it opens issue 1, "Dependency Dashboard", so your first
pull request may be number 2. Leave the issue open: Renovate lists its updates there. It can also merge
by itself the updates with `automerge` in `renovate.json`, once the checks pass. Without
`Dependency review` nobody looks for known vulnerabilities in those first: if you don't want that, set
`automerge` to `false` there.

Every Monday `Audit`, in the workflow `Security`, fails if a package has a known serious
vulnerability, also one that came with the template. It blocks no pull request. Update the package.

A new project has the weekly numbers on its delivery from the start, with nothing to set up: every Monday
the workflow `Measures` puts them on the page of its run. See `docs/agents/measures.md`.

On a private repo on the Free plan nothing stops a merge without checks, and `pnpm land` only says
that the queue is off. Agree in the team that a person merges each pull request on GitHub, only when
every check is green or skipped, and then looks at `CI` on `main`: "Without the merge queue" in
`docs/agents/landing.md`.

## 3. Connect it to AWS

You can do this later. Until then leave the three workflows off.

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

To release every merge to a `staging` of its own, see "A release at every merge" in
`docs/agents/aws.md`. Until then `Deploy staging` is green and does nothing.

When `Preview pool` is green, create the label that asks for a preview, because a new repo doesn't
have it, and turn previews on:

```sh
gh label create preview --description "Deploy a preview of this pull request on AWS"
gh workflow enable deploy-preview.yml
```

## 4. Protect `main`

**Skip this on a private repo on GitHub's Free plan**: GitHub refuses the ruleset there. A private repo
on a paid plan can have it, but the merge queue needs Enterprise Cloud. Without that, delete the rule
with `"type": "merge_queue"` from the file before you apply it. GitHub then still waits for the
required checks, but `pnpm land` says that the queue is off and a person merges on GitHub.

`.github/rulesets/main.json` holds the rules for `main`: a pull request without approvals, the
merge queue, the required checks, no force push and no deletion. Nobody can bypass them, so get
these ready first:

1. **The first pull request** of section 2, with every check green or skipped. On a public repo
   that includes the policy for `Gate guard`.
2. **`deploy-preview.yml`.** A workflow that is off never reports, and a required check that never
   reports blocks every pull request. Without AWS, choose one:
   - Turn it on again with `gh workflow enable deploy-preview.yml`. Pull requests that need no
     preview pass. One that needs it, such as a migration, fails until AWS is connected.
   - Leave it off, and delete `Preview needed` and `Deploy preview` from the ruleset file. Put
     them back when you connect AWS.

Then create the ruleset, as an admin of the repo:

```sh
gh api --method POST 'repos/{owner}/{repo}/rulesets' --input .github/rulesets/main.json
```

Or import the file in **Settings → Rules → Rulesets → New ruleset → Import a ruleset**. GitHub
doesn't read it from the repo: after a change, update the ruleset too. If `main` also has an old
rule in **Settings → Branches**, delete it once the ruleset is on, because GitHub applies both.

## 5. Set up Claude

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
