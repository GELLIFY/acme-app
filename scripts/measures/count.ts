import type { Commit, Facts, Period, PullRequest } from "./github";

/**
 * One line of the result. `cases` is how many things were looked at, such as the merges of the
 * period. With none the value can't be known, and `reason` says why: that is never a zero.
 */
export type Measure = {
  /** The start of its names in the telemetry backend: `<name>.<key of values>`, `<name>.cases`. */
  name: string;
  label: string;
  unit: "count" | "ratio" | "seconds" | "rounds";
  of: string;
} & (
  | {
      cases: number;
      values: Record<string, number>;
      /** What was found, by number of pull request, commit or run, to look it up on GitHub. */
      each: Record<string, number>;
    }
  | { cases: 0; reason: string }
);

/** How a merge that the queue made shows up in the timeline, next to the real removals. */
const mergedReason = "merged";

/** The round that a comment is the verdict of. Only its first line can say so. */
export function roundOf(comment: string): number | undefined {
  const round = /^## Review, round ([1-9]\d?)\b/.exec(comment.trimStart());
  return round ? Number(round[1]) : undefined;
}

/**
 * If a commit on main undoes another commit of main. Putting back what a revert took away is a
 * revert too, because it undoes the revert.
 */
export function isRepair(
  message: string,
  isOnMain: (sha: string) => boolean,
): boolean {
  // GitHub's own title for a merge commit says nothing. The pull request's title comes after it
  const text = message.replace(/^Merge pull request #\d+ from .*\n+/, "");
  // From git and from GitHub's button, or as a Conventional Commit
  if (/^(Revert|Reapply) "|^revert(\([^)\n]*\))?!?: /i.test(text)) return true;
  // A squashed pull request lists the messages of its commits. One of them can undo another commit
  // of the same branch, which main never had
  return [...text.matchAll(/^This reverts commit ([0-9a-f]{7,40})\b/gm)].some(
    ([, sha = ""]) => isOnMain(sha),
  );
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const high = sorted[middle] ?? Number.NaN;
  return sorted.length % 2 ? high : ((sorted[middle - 1] ?? high) + high) / 2;
}

const at = (date: string) => new Date(date).getTime() / 1000;

/** All the seconds that a pull request spent in the queue, without the time between two stays. */
export function secondsInQueue({ queueEvents, mergedAt }: PullRequest) {
  const events = [...queueEvents].sort(
    (a, b) => at(a.createdAt) - at(b.createdAt),
  );
  let total = 0;
  let since: number | undefined;
  for (const { __typename, createdAt } of events) {
    if (__typename === "AddedToMergeQueueEvent") {
      since ??= at(createdAt);
    } else if (since !== undefined) {
      total += at(createdAt) - since;
      since = undefined;
    }
  }
  if (since !== undefined && mergedAt) total += at(mergedAt) - since;
  return total;
}

/**
 * The seconds in which at least one required check was running on the last commit, before the
 * merge. So a check that starts again hours later adds its own time, and not the hours.
 */
export function secondsOfChecks(
  { checks, mergedAt }: PullRequest,
  required: string[],
): number | undefined {
  const times = checks
    .flatMap(({ name, conclusion, startedAt, completedAt }) =>
      name &&
      required.includes(name) &&
      conclusion !== "SKIPPED" &&
      startedAt &&
      completedAt &&
      mergedAt &&
      at(startedAt) < at(mergedAt)
        ? [[at(startedAt), Math.min(at(completedAt), at(mergedAt))] as const]
        : [],
    )
    .sort(([a], [b]) => a - b);
  if (times.length === 0) return undefined;
  let total = 0;
  let until = 0;
  for (const [start, end] of times) {
    total += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return total;
}

/** The names of the required checks in `.github/rulesets/main.json`. */
export function requiredChecks(ruleset: string): string[] {
  const { rules } = JSON.parse(ruleset) as {
    rules: {
      type: string;
      parameters?: { required_status_checks?: { context: string }[] };
    }[];
  };
  return rules
    .filter(({ type }) => type === "required_status_checks")
    .flatMap(({ parameters }) => parameters?.required_status_checks ?? [])
    .map(({ context }) => context);
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

export function count(
  facts: Facts,
  period: Period,
  required: string[],
): Measure[] {
  const { branch, pullRequests, hasQueue } = facts;
  const isIn = (date: string | null): date is string =>
    date !== null &&
    new Date(date) >= period.from &&
    new Date(date) < period.end;
  const numbered = (found: PullRequest[]) =>
    Object.fromEntries(found.map(({ number }) => [`#${number}`, 1]));

  const ended = pullRequests.filter(({ closedAt }) => isIn(closedAt));
  const merges = ended.filter((pr) => pr.mergedAt && pr.baseRefName === branch);
  const nothingMerged = `nothing was merged into ${branch} in the period`;

  /** A count is known when there was something to look at, also when it is zero. */
  const counted = (
    measure: { name: string; label: string; of: string },
    cases: number,
    each: Record<string, number>,
    reason: string,
  ): Measure =>
    cases === 0
      ? { ...measure, unit: "count", cases, reason }
      : {
          ...measure,
          unit: "count",
          cases,
          values: { count: Object.keys(each).length },
          each,
        };
  const timed = (
    measure: { name: string; label: string; of: string },
    each: Record<string, number>,
    reason: string,
  ): Measure => {
    const times = Object.values(each);
    return times.length === 0
      ? { ...measure, unit: "seconds", cases: 0, reason }
      : {
          ...measure,
          unit: "seconds",
          cases: times.length,
          values: { median: median(times), slowest: Math.max(...times) },
          each,
        };
  };
  /** The seconds of each merge, without the merges that have none. */
  const perMerge = (
    found: PullRequest[],
    time: (pr: PullRequest) => number | undefined,
  ) =>
    Object.fromEntries(
      found.flatMap((pr) => {
        const value = time(pr);
        return value === undefined ? [] : [[`#${pr.number}`, value]];
      }),
    );

  // Repairs. The queue once put a pull request on main as two commits with the same title, and GitHub
  // knew only one of them as its merge
  const firstLine = (message: string) => message.split("\n")[0];
  const mergeTitles = new Set(
    pullRequests.flatMap(({ mergeCommit }) =>
      mergeCommit ? [firstLine(mergeCommit.message)] : [],
    ),
  );
  const isPushed = ({ message, associatedPullRequests }: Commit) =>
    !mergeTitles.has(firstLine(message)) &&
    !associatedPullRequests.nodes.some(
      (pr) => pr.merged && pr.baseRefName === branch,
    );
  const pushes = facts.commits.filter(
    (commit) => isIn(commit.committedDate) && isPushed(commit),
  );
  const repairs = merges.filter(
    ({ mergeCommit }) =>
      mergeCommit && isRepair(mergeCommit.message, facts.isOnMain),
  );
  const pushedRepairs = pushes.filter(({ message }) =>
    isRepair(message, facts.isOnMain),
  );

  // Refusals
  const removals = pullRequests.flatMap((pr) =>
    pr.queueEvents
      .filter(
        (event) =>
          event.__typename === "RemovedFromMergeQueueEvent" &&
          isIn(event.createdAt),
      )
      .map((event) => ({ pr, event })),
  );
  const leftQueue = new Set(removals.map(({ pr }) => pr));
  const takenOut = new Set(
    removals
      .filter(
        ({ pr, event }) =>
          event.reason !== mergedReason &&
          // Merged by hand while it was in the queue
          !(pr.mergedAt && at(event.createdAt) >= at(pr.mergedAt)),
      )
      .map(({ pr }) => pr),
  );
  const finished = (facts.ciRuns ?? []).filter(({ conclusion }) =>
    ["success", "failure", "timed_out", "startup_failure"].includes(
      conclusion ?? "",
    ),
  );
  const failed = finished.filter(({ conclusion }) => conclusion !== "success");

  // Rounds: the highest number, so a verdict that was posted twice counts once
  const rounds = Object.fromEntries(
    ended.flatMap(({ number, comments }) => {
      const found = comments.flatMap((comment) => roundOf(comment) ?? []);
      return found.length ? [[`#${number}`, Math.max(...found)]] : [];
    }),
  );
  const roundCounts = Object.values(rounds);

  // Releases. A release takes main with everything merged until then, so the release of a merge is
  // the first good one of its own commit or of a later one
  const releases = facts.deployments.flatMap(({ commit, statuses }) => {
    const ends = statuses.nodes
      .filter(({ state }) => state === "SUCCESS")
      .map(({ createdAt }) => at(createdAt));
    return commit && ends.length
      ? [{ commit: at(commit.committedDate), end: Math.min(...ends) }]
      : [];
  });
  const firstCommit = Math.min(
    ...facts.deployments.flatMap(({ commit }) =>
      commit ? [at(commit.committedDate)] : [],
    ),
  );
  const withStaging = merges.filter(
    ({ mergeCommit }) =>
      mergeCommit && at(mergeCommit.committedDate) >= firstCommit,
  );
  const toStaging = perMerge(withStaging, ({ mergeCommit, mergedAt }) => {
    const ends = releases
      .filter(
        ({ commit }) => mergeCommit && commit >= at(mergeCommit.committedDate),
      )
      .map(({ end }) => end - at(mergedAt ?? ""));
    return ends.length ? Math.min(...ends) : undefined;
  });
  const released = Object.keys(toStaging).length;
  const notReleased = withStaging.length - released;

  const inQueue = merges.filter((pr) =>
    pr.queueEvents.some(
      ({ __typename }) => __typename === "AddedToMergeQueueEvent",
    ),
  );
  const noQueue = `GitHub shows no merge queue for ${branch}`;
  const mergesText = plural(merges.length, "merge");

  return [
    counted(
      {
        name: "delivery.repairs",
        label: `Repairs: changes on ${branch} that revert another one`,
        of: `${mergesText}, ${plural(pushes.length, "direct push", "direct pushes")}`,
      },
      merges.length + pushes.length,
      {
        ...numbered(repairs),
        ...Object.fromEntries(
          pushedRepairs.map(({ oid }) => [oid.slice(0, 12), 1]),
        ),
      },
      nothingMerged,
    ),
    merges.length === 0
      ? {
          name: "delivery.repairs_by_merge",
          label: "Repairs: share of the merges",
          of: mergesText,
          unit: "ratio",
          cases: 0,
          reason: nothingMerged,
        }
      : {
          name: "delivery.repairs_by_merge",
          label: "Repairs: share of the merges",
          of: mergesText,
          unit: "ratio",
          cases: merges.length,
          values: { share: repairs.length / merges.length },
          each: numbered(repairs),
        },
    counted(
      {
        name: "delivery.closed_unmerged",
        label: "Refusals: pull requests closed without a merge",
        of: plural(ended.length, "closed or merged pull request"),
      },
      ended.length,
      numbered(ended.filter((pr) => !pr.mergedAt)),
      "no pull request was closed or merged in the period",
    ),
    counted(
      {
        name: "delivery.taken_out_of_queue",
        label: "Refusals: pull requests taken out of the merge queue",
        of: `${plural(leftQueue.size, "pull request")} that left the queue`,
      },
      leftQueue.size,
      numbered([...takenOut]),
      hasQueue ? "no pull request left the merge queue in the period" : noQueue,
    ),
    counted(
      {
        name: "delivery.ci_failed",
        label: `Refusals: runs of CI on ${branch} that failed`,
        of: `${plural(finished.length, "run")} that passed or failed`,
      },
      finished.length,
      Object.fromEntries(failed.map(({ id }) => [`run ${id}`, 1])),
      facts.ciRuns
        ? `no run of CI on ${branch} passed or failed in the period`
        : "this project has no .github/workflows/ci.yml",
    ),
    roundCounts.length === 0
      ? {
          name: "delivery.rounds",
          label: "Rounds of review",
          of: "pull requests with a verdict",
          unit: "rounds",
          cases: 0,
          reason: ended.length
            ? "no pull request that was closed or merged in the period has a posted verdict"
            : "no pull request was closed or merged in the period",
        }
      : {
          name: "delivery.rounds",
          label: "Rounds of review",
          of: `${plural(roundCounts.length, "pull request")} with a verdict`,
          unit: "rounds",
          cases: roundCounts.length,
          values: {
            median: median(roundCounts),
            most: Math.max(...roundCounts),
            reached_three: roundCounts.filter((round) => round >= 3).length,
          },
          each: rounds,
        },
    timed(
      {
        name: "delivery.time_to_merge",
        label: "Time: from the first commit to the merge",
        of: mergesText,
      },
      perMerge(merges, ({ firstCommitAt, mergedAt }) =>
        firstCommitAt && mergedAt
          ? Math.max(0, at(mergedAt) - at(firstCommitAt))
          : undefined,
      ),
      nothingMerged,
    ),
    timed(
      {
        name: "delivery.time_in_queue",
        label: "Time: in the merge queue",
        of: `${plural(inQueue.length, "merge")} through the queue`,
      },
      perMerge(inQueue, secondsInQueue),
      hasQueue
        ? merges.length
          ? "nothing that was merged in the period went through the queue"
          : nothingMerged
        : noQueue,
    ),
    (() => {
      const times = perMerge(merges, (pr) => secondsOfChecks(pr, required));
      return timed(
        {
          name: "delivery.time_of_checks",
          label: "Time: the required checks on a pull request",
          of: `${plural(Object.keys(times).length, "merge")} with required checks`,
        },
        times,
        required.length === 0
          ? ".github/rulesets/main.json names no required check"
          : merges.length
            ? "no required check ran on what was merged in the period"
            : nothingMerged,
      );
    })(),
    timed(
      {
        name: "delivery.time_to_staging",
        label: "Time: from the merge to the end of its release to staging",
        of: `${plural(released, "released merge")}${notReleased ? `, ${notReleased} not released` : ""}`,
      },
      toStaging,
      !facts.hasStaging
        ? "this project has no staging"
        : merges.length === 0
          ? nothingMerged
          : withStaging.length === 0
            ? "nothing had been released to staging yet"
            : `none of the ${mergesText} has a finished release to staging`,
    ),
  ];
}
