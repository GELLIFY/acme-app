# Landing a change

`main` moves only through GitHub's merge queue, except in a project
[without one](#without-the-merge-queue). Nobody approves a change: the checks decide.

```sh
pnpm land <number>                  # put the pull request in the queue
pnpm land <number> --head <sha>     # only if this full commit is still its last one
```

Use `--head` with the commit you reviewed. `pnpm land` refuses a draft, a conflict, a fork, a base
other than `main`, and a required check that failed, is still running or never started. It never
merges by itself: if the queue is off, it says so and stops.

It asks GitHub to add the change to the queue and says so only when GitHub confirms it. When it ends
with "Look at the pull request before you try again", the change may be in the queue already.

It works from any checkout that has the script: the pull request's branch doesn't have to be there.
Right after a push it can answer "GitHub doesn't know yet if #123 can be merged. Try again in a
moment". Nothing is wrong: wait a little and run it again.

The queue puts the change on top of `main` and of the changes ahead of it, runs the checks again,
and squashes it into `main` when they pass. Your branch doesn't have to be up to date. It tests up to
three changes at a time. The first landing took about 80 seconds. A merge
releases to `staging`, if the project has it, and no further: a person promotes it to production, see
`docs/agents/aws.md`.

After the merge, `CI` runs once more on `main`. With a queue that repeats what the group just passed:
four jobs, free in a public repo and a few minutes of the plan in a private one. It is there for
projects [without a queue](#without-the-merge-queue), where nothing else tests `main`.

## Required checks

`.github/rulesets/main.json` lists them. GitHub counts a skipped job as passed, but waits for one
that never reports.

| Check                                | On a pull request                     | In the queue |
| ------------------------------------ | ------------------------------------- | ------------ |
| `Lint`, `Typecheck`, `Test`, `Build` | runs                                  | runs         |
| `Package signatures`                 | runs                                  | runs         |
| `Gate guard`                         | runs, with the rules of `main`        | passes       |
| `Preview needed`                     | runs                                  | answers "no" |
| `Deploy preview`                     | runs only if `Preview needed` says so | skipped      |
| `Dependency review`                  | runs, see below                       | skipped      |

A private repo has `Dependency review` only with GitHub Code Security. Without it,
`Dependency review available` says so and the review is skipped, so nobody looks for known
vulnerabilities in the packages a pull request adds. Until then, `Audit` looks at all of them every
Monday. The review starts again by itself when the repo gets Code Security or becomes public.

`Image` builds the container image and uses it. It runs in the same places but isn't required yet: a
failure doesn't keep a change out of `main`, so look at it yourself.

A new required check needs `merge_group` in its workflow and no `paths` or `branches` filter. When
you rename a job, rename it in the ruleset file and in GitHub's settings too, or nothing can land.

## When the queue removes a change

A change that fails in the queue is dropped: `main` doesn't move, and the pull request stays open.

1. The pull request's timeline says why. For a failed check, find the run and read its log:

   ```sh
   gh run list --event merge_group --status failure
   gh run view <run id> --log-failed
   ```

   The branch of the run has the pull request's number: `gh-readonly-queue/main/pr-<number>-…`.

2. The checks passed on your branch, so the cause is often a change that landed since. Merge
   `origin/main` into your branch, reproduce it with `pnpm check` and fix it there.
3. Push, wait for the checks, and run `pnpm land` again. If nothing was wrong with the change, such
   as a network error, land it again without a new commit.

The queue also removes a change when its checks don't answer within 15 minutes.

## When every pull request hangs

A required check that never reports blocks every pull request, and nobody can bypass the ruleset. If
a pull request can't fix it, an admin opens the ruleset in **Settings → Rules → Rulesets** and does
one of these:

- **Removes the one check that hangs** from the required checks. Everything else in the ruleset still
  protects `main`, and `pnpm land` works as before.
- **Disables the whole ruleset**, when that is not enough. Then it protects nothing: no merge queue,
  no required checks, and no block on direct pushes, force pushes or deleting `main`. Checks still
  run on pull requests, but GitHub doesn't wait for them. Only an old rule in **Settings →
  Branches**, if the repo has one, still holds. Until the ruleset is back, a person merges only what
  fixes the problem, and looks at the checks first.

As soon as the cause is fixed, the admin has to put the check back or turn the ruleset on again.
`.github/rulesets/main.json` has the full list to compare with.

## Without the merge queue

A private repo on GitHub's Free plan has no rulesets, no branch protection, no merge queue and no
auto-merge. GitHub also doesn't ask code owners for a review there, and accepts a direct push to
`main`. So the team has to agree on this:

1. `pnpm land` stops with "the merge queue is off". A person merges the pull request on GitHub. An
   agent never merges: it says that the pull request is ready.
2. GitHub doesn't wait for the checks, so look at them first. Each one must be green or skipped.
   `Preview needed` and `Deploy preview` are not in the list while `deploy-preview.yml` is off.
3. Renovate is the exception. It can merge by itself the updates with `automerge` in `renovate.json`,
   also where `Dependency review` is skipped. If you don't want that, set it to `false`.
4. The checks may have run before other changes landed. `CI` runs on `main` after the merge: if it
   fails, fix or revert that before you merge anything else. When several merges come close together,
   GitHub may cancel the runs in between, and the last one tests them all.

## Taking a change out of the queue

Click **Remove from queue** on the pull request. The `gh` commands can't do it, see
[GitHub's page](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue#removing-a-pull-request-from-a-merge-queue).
Once it is in `main`, undo it with a new pull request that reverts it.
