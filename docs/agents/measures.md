# Measures: how the delivery went, in numbers

```sh
pnpm measures                                    # the last seven full days
pnpm measures --from 2027-01-04 --to 2027-01-10  # these days, both included
pnpm measures --file measures.json               # also write them to a file
```

It reads GitHub with `gh`, as you, and changes nothing. Days are in UTC. With only `--from` it goes on until
yesterday, and with only `--to` it takes the seven days that end there. To ask about another repository
with the same workflows, put `GH_REPO=<owner>/<repo>` in front.

A number that can't be known says "not known" and why, such as no merge queue or nothing merged in the
period. So a zero is always a real one: there was something to count, and none of it was that.

## Every Monday

The workflow `Measures` runs it every Monday at 05:30 UTC for the last seven days. The numbers are on the
page of the run, and in the file `measures`, which GitHub keeps for 90 days:

```sh
gh run list --workflow measures.yml
gh run download <run id> --name measures
```

- Start it by hand with `gh workflow run measures.yml`, and add `-f from=2027-01-04 -f to=2027-01-10` for
  other days.
- It can only read the repository.
- **Red** means that a step failed, and its error says why. In `Count` it is a call to GitHub, which the
  error names, or a `from` or `to` that isn't a day. In the last step the telemetry backend didn't take the
  numbers: they are still on the page of the run and in the file. Before those it is the install. A week
  with nothing to count is green.
- **Not proven yet:** what the workflow's own token can read. If GitHub gives it an empty answer instead of
  an error for the merge queue, `staging` or the checks, that line says "not known" with a wrong reason.
  Compare it once with `pnpm measures` on your computer.
- It sends the numbers to the telemetry backend when the repository has the variable
  `OTEL_EXPORTER_OTLP_ENDPOINT`, and the secret `OTEL_EXPORTER_OTLP_HEADERS` if the backend needs a key.
  Both are in **Settings → Secrets and variables → Actions**. Days that you chose are not sent.
- In a public repo GitHub turns the schedule off after 60 days without activity.

## What each number means

"Merge" is a pull request merged into the main branch. Each thing counts in the period in which it
happened, and a pull request in the one in which it was merged or closed.

| Number                      | What it counts                                                                                                                           | What it doesn't say                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Repairs**                 | merges, and commits pushed to `main` without a pull request, that revert another commit. Putting back what a revert took away counts too | a repair made with a normal fix. GitHub can't tell it from any other change                                                                              |
| **Repairs, share**          | the merges that revert, out of all merges                                                                                                | direct pushes are not in it                                                                                                                              |
| **Closed without a merge**  | pull requests, into any branch                                                                                                           | why: one that was replaced, a trial, or an update that Renovate closed by itself counts like a refused one                                               |
| **Taken out of the queue**  | pull requests that left the merge queue without being merged, once each, also if they were merged later                                  | why: a failed check, a timeout, a conflict or a person                                                                                                   |
| **Failed runs of CI**       | runs of `CI` after a push to `main` that ended in a failure or a timeout, out of those that passed or failed                             | a run that failed and passed when someone started it again: GitHub keeps the last result. Cancelled runs are left out                                    |
| **Rounds of review**        | for each pull request with a verdict, the highest number in a comment that starts with `## Review, round <n>`                            | a pull request that is still open: it counts when it ends. Two pull requests with one verdict count as two. Anyone who can comment can write such a line |
| **First commit to merge**   | from the date its author's git gave the first commit, to the merge                                                                       | time worked. It includes nights and waiting                                                                                                              |
| **In the merge queue**      | for each merge, all its time in the queue, without the time between two stays                                                            | the time of a change that the queue refused and nobody merged                                                                                            |
| **Required checks**         | for each merge, how long at least one required check was running on its last commit before the merge                                     | the wait for a free machine, and the checks of earlier commits. Skipped checks are left out. If someone ran a check again, only its last run             |
| **From merge to `staging`** | from the merge to the end of the first good release that has it                                                                          | a merge that no release had yet: the last column says how many. Merges from before the first release are left out                                        |

- Times are given as the median and the slowest, with the number of its pull request.
- A revert is recognised by its title, `Revert "…"`, `Reapply "…"` or `revert: …`, or by git's sentence
  `This reverts commit …` if that commit is on `main`. So a branch that undoes one of its own commits
  doesn't count.
- A merge also takes a change out of the queue. GitHub gives that the reason `merged`, and every other
  reason counts as taken out.
- The release of a merge is the first good one that started from it or from a later merge. `Deploy staging`
  builds `main` as it is when the build starts, and GitHub doesn't say which commit that was. So for
  merges a few minutes apart the time can come out too long, and a merge can count as not released when an
  earlier run already took it along.
- The required checks are the ones in `.github/rulesets/main.json`, today's list also for an older period.
  GitHub has no rules to ask on a private repo on the Free plan.
- It makes about ten calls for a week: one for every 25 pull requests, and for every 100 commits, runs or
  comments. An older period needs more, because it reads the pull requests from the newest one back.

`scripts/measures/count.ts` has the definitions, and its tests the special cases.

## In the telemetry backend

```sh
pnpm measures --send measures.json
```

This sends the numbers of such a file, once, to the address in `OTEL_EXPORTER_OTLP_ENDPOINT`, with the key
in `OTEL_EXPORTER_OTLP_HEADERS` if the backend needs one: the same variables as the app. It reads them from
the shell, not from `.env`. Without the address it sends nothing and says so. If the backend doesn't take
the numbers, it fails.

They arrive as gauges, under the service `<repository>-delivery` so that they don't mix with the app's:

| Name                                                                                                                                          | Unit                  |
| --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `delivery.repairs.count`                                                                                                                      | changes on `main`     |
| `delivery.repairs_by_merge.share`                                                                                                             | 0 to 1                |
| `delivery.closed_unmerged.count`, `delivery.taken_out_of_queue.count`                                                                         | pull requests         |
| `delivery.ci_failed.count`                                                                                                                    | runs                  |
| `delivery.rounds.median`, `delivery.rounds.most`                                                                                              | rounds                |
| `delivery.rounds.reached_three`                                                                                                               | pull requests         |
| `delivery.time_to_merge`, `delivery.time_in_queue`, `delivery.time_of_checks`, `delivery.time_to_staging`, each with `.median` and `.slowest` | seconds               |
| each name without its last word, with `.cases`, such as `delivery.rounds.cases`                                                               | how many it looked at |

- A number that isn't known is not sent, so a graph has a gap there and not a zero.
- They carry the time they were sent, not their period. So send only the last seven days, soon after they
  end: older ones would look like this week's.
