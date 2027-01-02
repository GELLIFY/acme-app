import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real script with a fake `gh` that gives these answers, and that refuses GraphQL like a
// cloud session. The shape of the pull request, its checks and the rules is recorded from GitHub's
// REST API. The answers of the merge are written from its documentation
const head = "7d62d00cdddc94843193fb5ccc6002c5f97dcd9f";
const otherCommit = "a".repeat(40);

/** A check run with the workflow run it belongs to, or a commit status. */
type Check = {
  name?: string;
  status?: string;
  conclusion?: string | null;
  app?: { id: number };
  check_suite?: { id: number };
  /** Not in GitHub's answer: `land` puts it in the list of workflow runs */
  run?: { event: string; workflow_id: number | null };
  context?: string;
  state?: string;
};
// GitHub tells workflows apart by a number: two files can have the same `name:`
const workflows = ["CI", "Gate guard", "Deploy preview", "Security", "Other"];
/** A job, in a run of its workflow. A higher `run` is a later one. */
const job = (
  workflow: string,
  name: string,
  conclusion: string | null,
  run = 1,
  event = "pull_request",
): Check => {
  const workflow_id = workflows.indexOf(workflow);
  return {
    name,
    status: conclusion ? "completed" : "in_progress",
    conclusion,
    app: { id: 15368 },
    // Every run has a suite of its own
    check_suite: {
      id: run * 100 + workflow_id * 10 + (event === "push" ? 1 : 0),
    },
    run: { event, workflow_id },
  };
};
/** The same check from another app. GitHub Actions is app 15368. */
const fromApp = (name: string, id = 1): Check => ({
  name,
  status: "completed",
  conclusion: "success",
  app: { id: 99 },
  check_suite: { id },
});
/** A job of a workflow that GitHub gives no number for. */
const jobWithoutWorkflowId = (
  name: string,
  conclusion: string,
  run: number,
): Check => ({
  ...job("CI", name, conclusion, run),
  run: { event: "pull_request", workflow_id: null },
});
const lint = job("CI", "Lint", "success");
const others = [
  job("Gate guard", "Gate guard", "success"),
  job("Deploy preview", "Deploy preview", "skipped"),
  // Not required, so it doesn't count
  job("Security", "Audit", "failure"),
];

const repo: { id?: number; default_branch: string } = {
  id: 798269217,
  default_branch: "main",
};
const pullRequest = {
  number: 7,
  state: "open",
  merged: false,
  draft: false as boolean | null,
  mergeable: true as boolean | null,
  head: { sha: head, repo: { id: repo.id } as { id?: number } | null },
  base: { ref: "main", repo },
};
const requiredChecks = {
  type: "required_status_checks",
  parameters: {
    strict_required_status_checks_policy: false,
    required_status_checks: [
      { context: "Lint", integration_id: 15368 },
      { context: "Gate guard", integration_id: 15368 },
      { context: "Deploy preview", integration_id: 15368 },
    ],
  },
};
/** A second ruleset, with a check that may come from any app unless it names one */
const requireAlso = (context: string, app?: number) => ({
  type: "required_status_checks",
  parameters: { required_status_checks: [{ context, integration_id: app }] },
});
const mergeQueue = {
  type: "merge_queue",
  parameters: { merge_method: "SQUASH" },
};

const uuid = "4f1b1b0e-3c0d-4a57-9d0e-0f6f4f0f8f11";
const pending = {
  status: "pending",
  details: {
    message: "The merge is running in the background.",
    uuid,
    merge_action: "merge_queue",
    expected_head_sha: head,
  },
};
const enqueued = {
  status: "enqueued",
  details: { message: "The pull request was added to the merge queue." },
};
const failed = {
  status: "failed",
  details: { message: "The head commit changed." },
};

type Answers = {
  pr?: Partial<typeof pullRequest>;
  checks?: Check[];
  checksOf?: string;
  statusesOf?: string;
  /** How many GitHub says there are, whatever it lists */
  totals?: { checks?: number; statuses?: number; runs?: number };
  /** Whole answers. `null` is a `gh` that fails, and "" one that says nothing */
  prAnswer?: "" | null;
  rules?: unknown[] | "" | null;
  checkRuns?: "" | null;
  statuses?: "" | null;
  runs?: object | "" | null;
  queued?: object | "" | null;
  /** What GitHub says when asked how the merge went */
  outcome?: object | "" | null;
};

// The exact calls, so one more on any path fails the tests
const api = "api repos/{owner}/{repo}";
const readPullRequest = `${api}/pulls/7`;
const readRules = `${api}/rules/branches/main?per_page=100`;
const readChecks = [
  `${api}/commits/${head}/check-runs?per_page=100`,
  `${api}/commits/${head}/status?per_page=100`,
  `${api}/actions/runs?head_sha=${head}&per_page=100`,
];
const readAll = [readPullRequest, readRules, ...readChecks];
const version = "-H X-GitHub-Api-Version: 2026-03-10";
const enqueue = `api -X PUT repos/{owner}/{repo}/pulls/7/merge-async ${version} -f merge_action=merge_queue -f sha=${head}`;
const readOutcome = `${api}/pulls/7/merge-async/${uuid} ${version}`;

let folder: string;
let bin: string;
// Once, because macOS takes a moment to check each new program
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "land-"));
  bin = join(folder, "bin");
  writeTool(
    bin,
    "gh",
    `printf '%s ' "$@" >>"${folder}/calls"
printf '\\0' >>"${folder}/calls"
case "$*" in
  "api graphql"* | pr* | issue*) echo "gh: GitHub GraphQL is not available" >&2; exit 1 ;;
  "api -X PUT repos/{owner}/{repo}/pulls/7/merge-async "*) answer=queued ;;
  "api repos/{owner}/{repo}/pulls/7/merge-async/"*) answer=outcome ;;
  "api repos/{owner}/{repo}/pulls/7") answer=pr ;;
  "api repos/{owner}/{repo}/rules/branches/"*) answer=rules ;;
  *"/check-runs?"*) answer=checkRuns ;;
  *"/status?"*) answer=statuses ;;
  *"/actions/runs?"*) answer=runs ;;
  *) answer=none ;;
esac
[ -e "${folder}/$answer" ] || { echo "gh: HTTP 502" >&2; exit 1; }
cat "${folder}/$answer"`,
  );
  // The script waits between two questions about the merge
  writeTool(bin, "sleep", "exit 0");
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function writeTool(directory: string, name: string, script: string) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, name), `#!/bin/bash\n${script}\n`, {
    mode: 0o755,
  });
}

/** What `pnpm land` does with these answers from GitHub */
function land(
  args: string[],
  answers: Answers = {},
  { path = `${bin}:${process.env.PATH}`, script = "scripts/land.sh" } = {},
) {
  const { checks = [lint, ...others], totals = {} } = answers;
  const jobs = checks.filter((check) => check.name);
  const commitStatuses = checks.filter((check) => check.context);
  const workflowRuns = new Map(
    jobs.flatMap(({ run, check_suite }) =>
      run && check_suite
        ? [[check_suite.id, { ...run, check_suite_id: check_suite.id }]]
        : [],
    ),
  );
  const files = {
    pr: { ...pullRequest, ...answers.pr },
    rules: [mergeQueue, requiredChecks],
    checkRuns: {
      total_count: totals.checks ?? jobs.length,
      check_runs: jobs.map(({ run: _run, ...check }) => ({
        ...check,
        head_sha: answers.checksOf ?? head,
      })),
    },
    statuses: {
      sha: answers.statusesOf ?? head,
      total_count: totals.statuses ?? commitStatuses.length,
      statuses: commitStatuses,
    },
    runs: {
      total_count: totals.runs ?? workflowRuns.size,
      workflow_runs: [...workflowRuns.values()],
    },
    queued: enqueued,
    outcome: enqueued,
    ...Object.fromEntries(
      Object.entries({
        pr: answers.prAnswer,
        rules: answers.rules,
        checkRuns: answers.checkRuns,
        statuses: answers.statuses,
        runs: answers.runs,
        queued: answers.queued,
        outcome: answers.outcome,
      }).filter(([, answer]) => answer !== undefined),
    ),
  };
  rmSync(join(folder, "calls"), { force: true });
  for (const [name, content] of Object.entries(files)) {
    rmSync(join(folder, name), { force: true });
    if (content === null) continue;
    writeFileSync(
      join(folder, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }

  const { exitCode, stdout, stderr } = Bun.spawnSync(
    ["/bin/bash", script, ...args],
    { env: { ...process.env, PATH: path } },
  );
  const log = join(folder, "calls");
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\0") : [];
  return {
    exitCode,
    stdout: stdout.toString(),
    // The text of jq's own errors depends on its version
    stderr: stderr.toString().replace(/^jq: .*\n/gm, ""),
    calls: calls
      .map((call) => call.replace(/\s+/g, " ").trim())
      .filter((call) => call !== ""),
  };
}

const refused = (reason: string, calls: string[]) => ({
  exitCode: 1,
  stdout: "",
  stderr: `Not landed: ${reason}\n`,
  calls,
});
const landed = {
  exitCode: 0,
  stdout: `#7 is in the merge queue at ${head}\n`,
  stderr: "",
  calls: [...readAll, enqueue],
};
const stopped = (calls: string[]) => ({
  exitCode: expect.any(Number),
  stdout: "",
  stderr:
    "Stopped: GitHub gave an unexpected answer. Look at the pull request before you try again\n",
  calls,
});

describe("pnpm land", () => {
  it("puts a pull request that is ready in the queue, at the commit it looked at", () => {
    expect(land(["7"])).toEqual(landed);
  });

  it("accepts the reviewed commit when it is still the last one", () => {
    expect(land(["7", "--head", head])).toEqual(landed);
  });

  it("waits until GitHub says that it is in the queue", () => {
    expect(land(["7"], { queued: pending })).toEqual({
      ...landed,
      calls: [...landed.calls, readOutcome],
    });
  });

  it("never reports success when the merge failed, then or later", () => {
    const reason =
      "GitHub didn't accept #7 in the merge queue: The head commit changed.";
    expect(land(["7"], { queued: failed })).toEqual(
      refused(reason, landed.calls),
    );
    expect(land(["7"], { queued: pending, outcome: failed })).toEqual(
      refused(reason, [...landed.calls, readOutcome]),
    );
  });

  it("never reports success for an answer that is not the queue", () => {
    for (const status of ["merged", "ENQUEUED", "later"]) {
      const answer = { status, details: { message: "?" } };
      const reason = `GitHub answered "${status}" for #7, not "enqueued". Look at the pull request before you try again`;
      expect(land(["7"], { queued: answer })).toEqual(
        refused(reason, landed.calls),
      );
      expect(land(["7"], { queued: pending, outcome: answer })).toEqual(
        refused(reason, [...landed.calls, readOutcome]),
      );
    }
  });

  it("gives up when GitHub never says how the merge went", () => {
    const calls = [...landed.calls, ...Array(30).fill(readOutcome)];
    const unknown = refused(
      "GitHub hasn't said yet if #7 is in the merge queue. Look at the pull request before you try again",
      calls,
    );
    expect(land(["7"], { queued: pending, outcome: pending })).toEqual(unknown);
    // One that fails is asked again too
    expect(land(["7"], { queued: pending, outcome: null })).toEqual({
      ...unknown,
      stderr: "gh: HTTP 502\n".repeat(30) + unknown.stderr,
    });
  });

  it("reads the rules of the default branch, whatever its name", () => {
    const base = { ref: "team/x", repo: { ...repo, default_branch: "team/x" } };
    expect(land(["7"], { pr: { base } })).toEqual({
      ...landed,
      calls: landed.calls.map((call) =>
        call === readRules ? call.replace("main", "team%2Fx") : call,
      ),
    });
  });

  const notKnownYet =
    "GitHub doesn't know yet if #7 can be merged. Try again in a moment";
  const fork =
    "#7 comes from a fork. A person has to bring its commits into a branch of this repo";
  it.each<[string, Answers, string]>([
    ["a closed one", { pr: { state: "closed" } }, "#7 is CLOSED, not open"],
    [
      "a merged one",
      { pr: { state: "closed", merged: true } },
      "#7 is MERGED, not open",
    ],
    ["a fork", { pr: { head: { sha: head, repo: { id: 1 } } } }, fork],
    ["an unknown origin", { pr: { head: { sha: head, repo: null } } }, fork],
    [
      "an origin and a base that are both unknown",
      {
        pr: {
          head: { sha: head, repo: null },
          base: { ref: "main", repo: { default_branch: "main" } },
        },
      },
      fork,
    ],
    [
      "another base branch",
      { pr: { base: { ref: "release", repo } } },
      "#7 goes into release, not into main",
    ],
    ["a draft", { pr: { draft: true } }, "#7 is a draft"],
    ["an unknown draft", { pr: { draft: null } }, "#7 is a draft"],
    ["a conflict", { pr: { mergeable: false } }, "#7 has conflicts with main"],
    ["an unknown merge", { pr: { mergeable: null } }, notKnownYet],
  ])("refuses %s", (_, answers, reason) => {
    expect(land(["7"], answers)).toEqual(refused(reason, [readPullRequest]));
  });

  it("refuses a queue that is off", () => {
    expect(land(["7"], { rules: [requiredChecks] })).toEqual(
      refused(
        "the merge queue is off for main. An admin turns it on, see docs/new-project.md",
        [readPullRequest, readRules],
      ),
    );
  });

  it("refuses when the last commit is not the reviewed one", () => {
    expect(land(["7", "--head", otherCommit])).toEqual(
      refused(
        `#7 is now at ${head}, not at the reviewed commit ${otherCommit}. Review the new commits`,
        [readPullRequest],
      ),
    );
  });

  const tooMany = "it has more than 100 checks, and this script reads 100";
  const anotherCommit =
    "GitHub gave the checks of another commit. Try again in a moment";
  const missing = (...lines: string[]) =>
    `these checks have to pass first:\n${lines.map((line) => `  ${line}`).join("\n")}`;
  it.each<[string, Answers, string]>([
    [
      "a failed check",
      { checks: [job("CI", "Lint", "failure"), ...others] },
      missing("Lint: failure"),
    ],
    [
      "a cancelled check",
      { checks: [job("CI", "Lint", "cancelled"), ...others] },
      missing("Lint: cancelled"),
    ],
    [
      "a check that is still running",
      { checks: [job("CI", "Lint", null), ...others] },
      missing("Lint: in_progress"),
    ],
    [
      "a check that never started",
      { checks: others },
      missing("Lint: did not start"),
    ],
    [
      "a failed commit status",
      { checks: [{ context: "Lint", state: "error" }, ...others] },
      missing("Lint: error"),
    ],
    [
      "a commit without any check",
      { checks: [] },
      missing(
        "Deploy preview: did not start",
        "Gate guard: did not start",
        "Lint: did not start",
      ),
    ],
    [
      "a failure in the last run of a workflow",
      { checks: [job("CI", "Lint", "failure", 2), lint, ...others] },
      missing("Lint: failure"),
    ],
    [
      "a last run that has not reached the check yet",
      { checks: [lint, job("CI", "Test", null, 2), ...others] },
      missing("Lint: did not start"),
    ],
    [
      "a failure in another workflow with the same check",
      { checks: [lint, job("Other", "Lint", "failure"), ...others] },
      missing("Lint: failure"),
    ],
    [
      "a failure hidden by a later run of another workflow",
      {
        checks: [
          job("CI", "Lint", "failure"),
          job("Other", "Lint", "success", 2),
          ...others,
        ],
      },
      missing("Lint: failure"),
    ],
    [
      "a failure hidden by a later run for another event",
      {
        checks: [
          job("CI", "Lint", "failure"),
          job("CI", "Lint", "success", 2, "push"),
          ...others,
        ],
      },
      missing("Lint: failure"),
    ],
    [
      "a commit status in place of the job",
      { checks: [{ context: "Lint", state: "success" }, ...others] },
      missing("Lint: did not start"),
    ],
    [
      "a commit status in place of Gate guard",
      {
        checks: [
          lint,
          { context: "Gate guard", state: "success" },
          ...others.slice(1),
        ],
      },
      missing("Gate guard: did not start"),
    ],
    [
      "a check of another app in place of the job",
      { checks: [fromApp("Lint"), ...others] },
      missing("Lint: did not start"),
    ],
    [
      "a check that only the second ruleset requires",
      { rules: [mergeQueue, requiredChecks, requireAlso("Extra")] },
      missing("Extra: did not start"),
    ],
    [
      "a failure hidden by a later run of a workflow without an id",
      {
        checks: [
          jobWithoutWorkflowId("Lint", "failure", 1),
          jobWithoutWorkflowId("Lint", "success", 2),
          ...others,
        ],
      },
      "some checks have no workflow id, so a failure could hide behind a later pass",
    ],
    ["more checks than it reads", { totals: { checks: 101 } }, tooMany],
    ["more statuses than it reads", { totals: { statuses: 101 } }, tooMany],
    ["more workflow runs than it reads", { totals: { runs: 101 } }, tooMany],
    ["checks of another commit", { checksOf: otherCommit }, anotherCommit],
    ["statuses of another commit", { statusesOf: otherCommit }, anotherCommit],
    [
      "a failure before a later pass when no workflow run is known",
      {
        checks: [
          job("CI", "Lint", "failure"),
          job("CI", "Lint", "success", 2),
          ...others,
        ],
        runs: { total_count: 0, workflow_runs: [] },
      },
      missing("Lint: failure"),
    ],
    [
      "a branch that requires no checks",
      { rules: [mergeQueue] },
      "no ruleset requires any check, so nothing would test it",
    ],
  ])("refuses %s", (_, answers, reason) => {
    expect(land(["7"], answers)).toEqual(
      refused(`#7 is not ready: ${reason}`, readAll),
    );
  });

  it("counts only the last run of a workflow", () => {
    const checks = [job("CI", "Lint", "cancelled"), ...others];
    checks.push(job("CI", "Lint", "success", 2));
    expect(land(["7"], { checks })).toEqual(landed);
  });

  it("accepts a neutral check", () => {
    const checks = [job("CI", "Lint", "neutral"), ...others];
    expect(land(["7"], { checks })).toEqual(landed);
  });

  it("accepts a check of any app when the rule names none", () => {
    const rules = [mergeQueue, requiredChecks, requireAlso("Extra")];
    const status = { context: "Extra", state: "success" };
    for (const extra of [status, fromApp("Extra")]) {
      const checks = [lint, ...others, extra, fromApp("Unrelated", 2)];
      expect(land(["7"], { checks, rules })).toEqual(landed);
    }
  });

  it("accepts a check of the app in the rule next to one of another app", () => {
    const checks = [lint, fromApp("Lint"), ...others];
    expect(land(["7"], { checks })).toEqual(landed);
  });

  it("needs a result from each app when two rulesets name different ones", () => {
    const rules = [mergeQueue, requiredChecks, requireAlso("Lint", 99)];
    const both = [lint, fromApp("Lint")];
    for (const only of both) {
      expect(land(["7"], { checks: [only, ...others], rules })).toEqual(
        refused(`#7 is not ready: ${missing("Lint: did not start")}`, readAll),
      );
    }
    expect(land(["7"], { checks: [...both, ...others], rules })).toEqual(
      landed,
    );
  });

  it.each<[string, Answers, string, string[]]>([
    [
      "the pull request",
      { prAnswer: null },
      "can't read pull request #7",
      [readPullRequest],
    ],
    [
      "the rules",
      { rules: null },
      "can't read the rules of main",
      [readPullRequest, readRules],
    ],
    [
      "the checks",
      { checkRuns: null },
      "can't read the checks of #7",
      readAll.slice(0, 3),
    ],
    [
      "the statuses",
      { statuses: null },
      "can't read the commit statuses of #7",
      readAll.slice(0, 4),
    ],
    [
      "the workflow runs",
      { runs: null },
      "can't read the workflow runs of #7",
      readAll,
    ],
    [
      "the queue",
      { queued: null },
      "GitHub didn't confirm that #7 is in the merge queue. Look at the pull request before you try again",
      landed.calls,
    ],
  ])("says so when GitHub fails on %s", (_, answers, reason, calls) => {
    const result = refused(reason, calls);
    expect(land(["7"], answers)).toEqual({
      ...result,
      stderr: `gh: HTTP 502\n${result.stderr}`,
    });
  });

  it.each<[string, Answers, string[]]>([
    ["the pull request", { prAnswer: "" }, [readPullRequest]],
    ["the rules", { rules: "" }, [readPullRequest, readRules]],
    ["the checks", { checkRuns: "" }, readAll],
    ["the statuses", { statuses: "" }, readAll],
    ["the workflow runs", { runs: "" }, readAll],
    ["the queue", { queued: "" }, landed.calls],
    ["the state of the merge", { queued: { details: {} } }, landed.calls],
    [
      "where to ask how it went",
      { queued: { status: "pending", details: {} } },
      landed.calls,
    ],
    [
      "how it went",
      { queued: pending, outcome: "" },
      [...landed.calls, readOutcome],
    ],
  ])("stops on an empty answer about %s", (_, answers, calls) => {
    const result = land(["7"], answers);
    expect(result).toEqual(stopped(calls));
    // Whatever jq failed with
    expect(result.exitCode).not.toBe(0);
  });

  it.each([
    [[]],
    [["main"]],
    [["https://github.com/other/repo/pull/7"]],
    [["7x"]],
    [["x7"]],
    [["07"]],
    [["7", "--admin"]],
    [["--admin", "7"]],
    [["7", "8"]],
    [["7", "--head"]],
    [["7", "--head", ""]],
    [["7", "--head", head.slice(0, 7)]],
    [["7", "--head", `${head}0`]],
    [["7", "--head", head, "--admin"]],
    [["7", "--squash", head]],
  ])("refuses the arguments %j before it asks GitHub anything", (args) => {
    expect(land(args)).toEqual(
      refused(
        "Usage: pnpm land <pull request number> [--head <full commit sha>]",
        [],
      ),
    );
  });

  it("says which tool is missing", () => {
    expect(land(["7"], {}, { path: bin })).toEqual(
      refused("missing tool: jq", []),
    );
    const onlyJq = join(folder, "only-jq");
    writeTool(onlyJq, "jq", "exit 1");
    expect(land(["7"], {}, { path: onlyJq })).toEqual(
      refused("missing tool: gh", []),
    );
    // One in node_modules doesn't count
    const shadow = join(folder, "node_modules/only-jq");
    writeTool(shadow, "jq", "exit 1");
    expect(land(["7"], {}, { path: `${shadow}:${bin}` })).toEqual(
      refused("missing tool: jq", []),
    );
  });

  it("starts with the system's bash, which no package can replace", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(scripts.land).toBe("/bin/bash scripts/land.sh");
  });

  it("never runs a tool from node_modules or from the repo", () => {
    const copy = join(folder, "repo");
    const script = join(copy, "scripts/land.sh");
    mkdirSync(join(copy, "scripts"), { recursive: true });
    copyFileSync("scripts/land.sh", script);
    const shadows = [
      join(copy, "tools"),
      join(copy, "node_modules/.bin"),
      join(folder, "node_modules/.bin"),
    ];
    for (const directory of shadows) {
      for (const tool of ["gh", "jq", "git"]) {
        writeTool(directory, tool, `echo "shadow ${tool}" >&2; exit 1`);
      }
      const path = `${directory}:${bin}:${process.env.PATH}`;
      expect(land(["7"], {}, { path, script })).toEqual(landed);
    }
    // A relative folder depends on where the script runs
    writeTool(join(folder, "outside"), "gh", "exit 1");
    const path = `../outside:tools::${bin}:${process.env.PATH}`;
    expect(land(["7"], {}, { path, script })).toEqual(landed);
  });
});
