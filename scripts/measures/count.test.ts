import { describe, expect, it } from "bun:test";
import {
  type Answers,
  fakeGh,
  pullRequest,
  pullRequestsOf,
  recorded,
} from "./answers";
import { count, isRepair, median, requiredChecks, roundOf } from "./count";
import { readFacts } from "./github";
import { choosePeriod } from "./period";

const now = new Date("2027-01-02T09:00:00Z");
const period = choosePeriod(now, "2026-12-31", "2027-01-02");
const required = ["Lint", "Test", "Gate guard", "Deploy preview"];

/** Everything that was counted, by name, after a change to the recorded answers. */
function measure(
  change: (answers: Answers) => void = () => {},
  { onMain = [] as string[], days = period, checks = required } = {},
) {
  const answers = recorded();
  change(answers);
  const facts = readFacts(fakeGh(answers, onMain), days);
  return Object.fromEntries(
    count(facts, days, checks).map(({ name, ...rest }) => [
      name.replace("delivery.", ""),
      rest,
    ]),
  );
}
const retitle = (answers: Answers, number: number, message: string) => {
  const { mergeCommit } = pullRequest(answers, number);
  if (!mergeCommit) throw new Error(`#${number} isn't merged`);
  mergeCommit.message = message;
};
const added = (createdAt: string) => ({
  __typename: "AddedToMergeQueueEvent",
  createdAt,
});
const removed = (createdAt: string, reason: string) => ({
  __typename: "RemovedFromMergeQueueEvent",
  createdAt,
  reason,
});

describe("repairs", () => {
  it("are none of the recorded merges, which is a known zero", () => {
    const { repairs, repairs_by_merge: share } = measure();
    // #252 is on main as two commits, and is still one merge and no direct push
    expect(repairs).toMatchObject({
      cases: 5,
      of: "5 merges, 0 direct pushes",
      values: { count: 0 },
    });
    expect(share).toMatchObject({ cases: 5, values: { share: 0 } });
  });

  it("count a revert, and a revert of that revert, as one each", () => {
    const sha = "77e25a891e9f3af5096656a7ab617a17051d5265";
    const { repairs, repairs_by_merge: share } = measure((answers) => {
      retitle(
        answers,
        260,
        `Revert "fix: read the address (#252)" (#260)\n\nThis reverts commit ${sha}.`,
      );
      retitle(
        answers,
        261,
        `Revert "Revert "fix: read the address (#252)" (#260)" (#261)\n\nThis reverts commit 81ec2d7a2584e1bdbfc58f6554b0d07f2ef4d97d.`,
      );
    });
    expect(repairs).toMatchObject({
      values: { count: 2 },
      each: { "#260": 1, "#261": 1 },
    });
    expect(share).toMatchObject({ cases: 5, values: { share: 0.4 } });
  });

  it("count a revert that was pushed to main without a pull request, but not as a merge", () => {
    const { repairs, repairs_by_merge: share } = measure((answers) => {
      answers.commits.data.repository.object.history.nodes.push({
        oid: "b".repeat(40),
        message: 'Revert "feat: something"',
        committedDate: "2027-01-01T12:00:00Z",
        associatedPullRequests: { nodes: [] },
      });
    });
    expect(repairs).toMatchObject({
      of: "5 merges, 1 direct push",
      values: { count: 1 },
      each: { bbbbbbbbbbbb: 1 },
    });
    expect(share).toMatchObject({ values: { share: 0 } });
  });

  it("count a pushed revert that has the number of the change it undoes in its title", () => {
    const { repairs } = measure((answers) => {
      answers.commits.data.repository.object.history.nodes.push({
        oid: "b".repeat(40),
        message: "revert: read the visitor's address (#252)",
        committedDate: "2027-01-01T18:00:00Z",
        associatedPullRequests: { nodes: [] },
      });
    });
    expect(repairs).toMatchObject({ each: { bbbbbbbbbbbb: 1 } });
  });

  const branchCommit = "a".repeat(40);
  const mainCommit = "c".repeat(40);
  it.each([
    ['Revert "feat: x" (#2)', true],
    ['Reapply "feat: x" (#3)', true],
    ["revert(api)!: take the new field away (#4)", true],
    ['Merge pull request #5 from team/revert-4\n\nRevert "feat: x"', true],
    [`fix: go back (#6)\n\nThis reverts commit ${mainCommit}.`, true],
    // Squashed, with a commit that undid another one of the same branch
    [
      `feat: y (#7)\n\n* Revert "try z"\n\nThis reverts commit ${branchCommit}.`,
      false,
    ],
    ["feat: revert a release with one command (#8)", false],
    ["Revert button: change its colour (#9)", false],
  ])("%s", (message, expected) => {
    expect(isRepair(message, (sha) => sha === mainCommit)).toBe(expected);
  });
});

describe("the merges", () => {
  it("are only the ones into the main branch", () => {
    const { time_to_merge: time, closed_unmerged: closed } = measure(
      (answers) => {
        pullRequest(answers, 252).baseRefName = "feat/something";
      },
    );
    expect(time).toMatchObject({ cases: 4 });
    // It was still merged, and not refused
    expect(closed).toMatchObject({ cases: 7, values: { count: 2 } });
  });

  it("count from the first second of the period until the last one", () => {
    const end = (answers: Answers, number: number, date: string) =>
      Object.assign(pullRequest(answers, number), {
        mergedAt: date,
        closedAt: date,
      });
    const { time_to_merge: time } = measure(
      (answers) => {
        end(answers, 224, "2026-12-31T23:59:59Z");
        end(answers, 244, "2027-01-01T00:00:00Z");
        end(answers, 252, "2027-01-01T23:59:59Z");
        end(answers, 260, "2027-01-02T00:00:00Z");
      },
      { days: choosePeriod(now, "2027-01-01", "2027-01-01") },
    );
    expect(time).toMatchObject({
      cases: 2,
      each: { "#252": expect.any(Number), "#244": expect.any(Number) },
    });
  });
});

describe("refusals", () => {
  it("are the recorded ones, and a merge that leaves the queue is none", () => {
    const counted = measure();
    expect(counted.closed_unmerged).toMatchObject({
      cases: 7,
      values: { count: 2 },
      each: { "#234": 1, "#217": 1 },
    });
    expect(counted.taken_out_of_queue).toMatchObject({
      cases: 6,
      each: { "#217": 1 },
    });
    expect(counted.ci_failed).toMatchObject({ cases: 3, values: { count: 0 } });
  });

  it("count a pull request that was merged after it left the queue, once", () => {
    const counted = measure((answers) => {
      pullRequest(answers, 260).queueEvents.nodes = [
        added("2027-01-02T02:00:00Z"),
        removed("2027-01-02T02:02:00Z", "failed_checks"),
        added("2027-01-02T02:05:00Z"),
        removed("2027-01-02T02:06:00Z", "manual"),
        ...pullRequest(answers, 260).queueEvents.nodes,
      ];
    });
    expect(counted.taken_out_of_queue).toMatchObject({
      cases: 6,
      values: { count: 2 },
      each: { "#217": 1, "#260": 1 },
    });
    expect(counted.closed_unmerged).toMatchObject({ values: { count: 2 } });
    // 2 min, 1 min and the last 1 min 41 s, without what was between them
    expect(counted.time_in_queue).toMatchObject({ each: { "#260": 281 } });
  });

  it("count one that the queue refused and that is still open", () => {
    const counted = measure((answers) => {
      pullRequest(answers, 217).closedAt = null;
    });
    expect(counted.taken_out_of_queue).toMatchObject({ each: { "#217": 1 } });
    expect(counted.closed_unmerged).toMatchObject({ cases: 6 });
  });

  it("don't count a merge by hand while the change was in the queue", () => {
    const counted = measure((answers) => {
      pullRequest(answers, 260).queueEvents.nodes = [
        added("2027-01-02T02:33:17Z"),
        removed("2027-01-02T02:34:59Z", "something else"),
      ];
    });
    expect(counted.taken_out_of_queue).toMatchObject({
      values: { count: 1 },
      each: { "#217": 1 },
    });
  });

  it("count the runs of CI that failed, without cancelled and unfinished ones", () => {
    const { ci_failed: failed } = measure((answers) => {
      const endings = ["failure", "timed_out", "cancelled", null, "success"];
      answers.runs = {
        total_count: endings.length,
        workflow_runs: endings.map((conclusion, id) => ({ id, conclusion })),
      };
    });
    expect(failed).toMatchObject({
      cases: 3,
      values: { count: 2 },
      each: { "run 0": 1, "run 1": 1 },
    });
  });
});

describe("rounds", () => {
  it("are the highest one that was posted, also when an earlier one is missing", () => {
    expect(measure().rounds).toMatchObject({
      cases: 4,
      values: { median: 1.5, most: 2, reached_three: 0 },
      each: { "#261": 2, "#260": 1, "#252": 1, "#244": 2 },
    });
  });

  it("count a verdict that was posted twice once", () => {
    const { rounds } = measure((answers) => {
      pullRequest(answers, 260).comments.nodes = [
        { body: "## Review, round 1 of 3\n\nproblems" },
        { body: "## Review, round 1 of 3\n\nproblems" },
      ];
      pullRequest(answers, 252).comments.nodes = [1, 2, 3, 3].map((round) => ({
        body: `## Review, round ${round} of 3`,
      }));
    });
    expect(rounds).toMatchObject({
      values: { most: 3, reached_three: 1 },
      each: { "#260": 1, "#252": 3 },
    });
  });

  it.each([
    ["## Review, round 2 of 3\n\nok", 2],
    ["## Review, round 1: can land", 1],
    ["> ## Review, round 2 of 3\n\nI don't agree", undefined],
    ["See below\n\n## Review, round 2 of 3", undefined],
    ["## Review", undefined],
  ])("%j is round %p", (comment, round) => {
    expect(roundOf(comment)).toBe(round);
  });
});

describe("times", () => {
  it("run from the first commit to the merge", () => {
    expect(measure().time_to_merge).toMatchObject({
      cases: 5,
      // #224 took 24 min 51 s, #252 took 41 min 50 s, #260 2 h 6 min 44 s, #261 2 h 12 min 31 s
      values: { median: 7604, slowest: 10861 },
      each: { "#224": 1491, "#252": 2510, "#260": 7604, "#261": 7951 },
    });
  });

  it("run in the queue until the merge", () => {
    expect(measure().time_in_queue).toMatchObject({
      cases: 5,
      values: { median: 101, slowest: 176 },
      each: { "#261": 101, "#260": 101, "#252": 176, "#244": 99, "#224": 69 },
    });
  });

  it("count the checks while one was running, and only before the merge", () => {
    // Gate guard ran again two minutes later, and Preview needed after the merge. On #224 Deploy
    // preview took the longest, and Gate guard ran again during it and after it
    expect(measure().time_of_checks).toMatchObject({
      each: { "#261": 84, "#224": 362 },
    });
  });

  it("count a check that was still running at the merge only until then", () => {
    const counted = measure((answers) => {
      const [last] = pullRequest(answers, 261).lastCommit.nodes;
      last?.commit.statusCheckRollup?.contexts.nodes.push(
        {
          name: "Lint",
          conclusion: "SUCCESS",
          startedAt: "2027-01-02T02:40:40Z",
          completedAt: "2027-01-02T02:50:00Z",
        },
        {
          name: "Test",
          conclusion: "SUCCESS",
          startedAt: "2027-01-02T02:41:00Z",
          completedAt: "2027-01-02T02:51:00Z",
        },
      );
    });
    expect(counted.time_of_checks).toMatchObject({ each: { "#261": 89 } });
  });

  it("count a release to staging from the merge, also when a later release had it", () => {
    const counted = measure((answers) => {
      const { nodes } = answers.deployments.data.repository.deployments;
      const older = nodes[1];
      if (older) older.statuses.nodes = [{ state: "FAILURE", createdAt: "x" }];
    });
    // #260 went out with #261. What was merged before the first release doesn't count
    expect(counted.time_to_staging).toMatchObject({
      cases: 2,
      each: { "#261": 127, "#260": 474 },
    });
    expect(measure().time_to_staging).toMatchObject({
      of: "2 released merges",
      each: { "#261": 127, "#260": 159 },
    });
  });

  it("say how many merges no release had", () => {
    const counted = measure((answers) => {
      const [newest] = answers.deployments.data.repository.deployments.nodes;
      if (newest) newest.statuses.nodes = [{ state: "ERROR", createdAt: "x" }];
    });
    expect(counted.time_to_staging).toMatchObject({
      cases: 1,
      of: "1 released merge, 1 not released",
    });
  });

  it("have a median", () => {
    expect([median([3, 1, 2]), median([4, 1, 2, 3])]).toEqual([2, 2.5]);
  });
});

describe("what can't be known", () => {
  const reasons = (counted: ReturnType<typeof measure>) =>
    Object.fromEntries(
      Object.entries(counted).map(([name, value]) => {
        // Never a zero, in the table or in the telemetry backend
        expect(value).not.toHaveProperty("values");
        return [name, "reason" in value ? value.reason : undefined];
      }),
    );

  it("says so when nothing happened in the period", () => {
    const days = choosePeriod(now, "2026-12-27", "2026-12-28");
    const nothingMerged = "nothing was merged into main in the period";
    const nothingEnded = "no pull request was closed or merged in the period";
    const counted = measure(
      (answers) => {
        answers.runs = { total_count: 0, workflow_runs: [] };
      },
      { days },
    );
    expect(reasons(counted)).toEqual({
      repairs: nothingMerged,
      repairs_by_merge: nothingMerged,
      closed_unmerged: nothingEnded,
      taken_out_of_queue: "no pull request left the merge queue in the period",
      ci_failed: "no run of CI on main passed or failed in the period",
      rounds: nothingEnded,
      time_to_merge: nothingMerged,
      time_in_queue: nothingMerged,
      time_of_checks: nothingMerged,
      time_to_staging: nothingMerged,
    });
  });

  it("says so without a merge queue, staging, verdicts and CI", () => {
    const counted = measure((answers) => {
      const { repository } = answers.repository.data;
      repository.mergeQueue = null;
      repository.environments.nodes = [];
      answers.workflows.workflows = [];
      for (const pr of pullRequestsOf(answers)) {
        pr.queueEvents.nodes = [];
        pr.comments.nodes = [];
      }
    });
    const {
      taken_out_of_queue,
      time_in_queue,
      time_to_staging,
      rounds,
      ci_failed,
      ...known
    } = counted;
    expect(
      reasons({
        taken_out_of_queue,
        time_in_queue,
        time_to_staging,
        rounds,
        ci_failed,
      } as typeof counted),
    ).toEqual({
      taken_out_of_queue: "GitHub shows no merge queue for main",
      time_in_queue: "GitHub shows no merge queue for main",
      time_to_staging: "this project has no staging",
      rounds:
        "no pull request that was closed or merged in the period has a posted verdict",
      ci_failed: "this project has no .github/workflows/ci.yml",
    });
    for (const measured of Object.values(known)) {
      expect(measured).toHaveProperty("values");
    }
  });

  it("says so when no check is required", () => {
    expect(measure(undefined, { checks: [] }).time_of_checks).toMatchObject({
      reason: ".github/rulesets/main.json names no required check",
    });
  });
});

it("reads the required checks from the ruleset", async () => {
  const ruleset = await Bun.file(".github/rulesets/main.json").text();
  expect(requiredChecks(ruleset)).toContain("Lint");
  expect(requiredChecks('{"rules":[{"type":"deletion"}]}')).toEqual([]);
});
