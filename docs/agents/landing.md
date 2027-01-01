# Landing a change

`main` moves only through GitHub's merge queue. Nobody approves a change: the checks decide.

```sh
pnpm land <number>                  # put the pull request in the queue
pnpm land <number> --head <sha>     # only if this full commit is still its last one
```

Use `--head` with the commit you reviewed. `pnpm land` refuses a draft, a conflict, a fork, a base
other than `main`, and a required check that failed, is still running or never started. It never
merges by itself: if the queue is off, it says so and stops.

The queue puts the change on top of `main` and of the changes ahead of it, runs the checks again,
and squashes it into `main` when they pass. Your branch doesn't have to be up to date. It tests up to
three changes at a time. A merge releases nothing: production is released by hand.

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
| `Dependency review`                  | runs                                  | skipped      |

A new required check needs `merge_group` in its workflow and no `paths` or `branches` filter. When
you rename a job, rename it in the ruleset file and in GitHub's settings too, or nothing can land.

## When the queue removes a change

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

## Taking a change out of the queue

Click **Remove from queue** on the pull request. The `gh` commands can't do it, see
[GitHub's page](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue#removing-a-pull-request-from-a-merge-queue).
Once it is in `main`, undo it with a new pull request that reverts it.
