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

// Runs the real script with a fake `gh` that gives these answers. Their shape is recorded from
// GitHub: the pull request and its checks from this repo, the rules from one that has a queue
const head = "7d62d00cdddc94843193fb5ccc6002c5f97dcd9f";
const otherCommit = "a".repeat(40);

type Check = {
  name?: string;
  status?: string;
  conclusion?: string | null;
  context?: string;
  state?: string;
  checkSuite?: {
    databaseId: number;
    app: { databaseId: number };
    workflowRun: {
      event: string;
      workflow: { databaseId: number | null };
    } | null;
  };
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
): Check => ({
  name,
  status: conclusion ? "COMPLETED" : "IN_PROGRESS",
  conclusion,
  checkSuite: {
    databaseId: run,
    app: { databaseId: 15368 },
    workflowRun: {
      event,
      workflow: { databaseId: workflows.indexOf(workflow) },
    },
  },
});
/** The same check from another app. GitHub Actions is app 15368. */
const fromApp = (name: string, databaseId = 1): Check => ({
  name,
  status: "COMPLETED",
  conclusion: "SUCCESS",
  checkSuite: { databaseId, app: { databaseId: 99 }, workflowRun: null },
});
/** A job of a workflow that GitHub gives no number for. */
const jobWithoutWorkflowId = (
  name: string,
  conclusion: string,
  run: number,
): Check => ({
  name,
  status: "COMPLETED",
  conclusion,
  checkSuite: {
    databaseId: run,
    app: { databaseId: 15368 },
    workflowRun: { event: "pull_request", workflow: { databaseId: null } },
  },
});
const lint = job("CI", "Lint", "SUCCESS");
const others = [
  job("Gate guard", "Gate guard", "SUCCESS"),
  job("Deploy preview", "Deploy preview", "SKIPPED"),
  // Not required, so it doesn't count
  job("Security", "Audit", "FAILURE"),
];

const pullRequest = {
  id: "PR_kwDOL5SfIc8AAAABb8qFIA",
  state: "OPEN",
  isDraft: false as boolean | null,
  isCrossRepository: false as boolean | null,
  mergeable: "MERGEABLE",
  headRefOid: head,
  baseRefName: "main",
  isInMergeQueue: false,
  isMergeQueueEnabled: true as boolean | null,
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

type Answers = {
  pr?: Partial<typeof pullRequest>;
  defaultBranch?: string;
  /** `null` is a commit without any check */
  checks?: Check[] | null;
  checksOf?: string;
  moreChecks?: boolean;
  /** Whole answers. `null` is a `gh` that fails, and "" one that says nothing */
  prAnswer?: string | null;
  rules?: unknown[] | "" | null;
  queued?: object | "" | null;
};

// The exact calls, so one more on any path fails the tests
const readPullRequest = [
  "api graphql -F owner={owner} -F repo={repo} -F number=7 -f query=",
  "query($owner: String!, $repo: String!, $number: Int!) {",
  "repository(owner: $owner, name: $repo) {",
  "defaultBranchRef { name }",
  "pullRequest(number: $number) {",
  "id state isDraft isCrossRepository mergeable headRefOid baseRefName",
  "isInMergeQueue isMergeQueueEnabled",
  "commits(last: 1) { nodes { commit { oid statusCheckRollup {",
  "contexts(first: 100) { pageInfo { hasNextPage } nodes {",
  "... on CheckRun { name status conclusion",
  "checkSuite { databaseId app { databaseId }",
  "workflowRun { event workflow { databaseId } } } }",
  "... on StatusContext { context state }",
  "} } } } } } } } }",
].join(" ");
const readRules = "api repos/{owner}/{repo}/rules/branches/main?per_page=100";
const enqueue = [
  `api graphql -f id=${pullRequest.id} -f head=${head} -f query=`,
  "mutation($id: ID!, $head: GitObjectID!) {",
  "enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {",
  "mergeQueueEntry { position } } }",
].join(" ");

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
  *mutation*) answer=queued ;;
  "api graphql"*) answer=pr ;;
  "api repos/{owner}/{repo}/rules/branches/"*) answer=rules ;;
  *) answer=none ;;
esac
[ -e "${folder}/$answer" ] || { echo "gh: HTTP 502" >&2; exit 1; }
cat "${folder}/$answer"`,
  );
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
  const {
    checks = [lint, ...others],
    rules = [mergeQueue, requiredChecks],
    queued = {
      data: { enqueuePullRequest: { mergeQueueEntry: { position: 2 } } },
    },
  } = answers;
  const rollup = checks && {
    contexts: {
      pageInfo: { hasNextPage: answers.moreChecks ?? false },
      nodes: checks,
    },
  };
  const commit = {
    oid: answers.checksOf ?? head,
    statusCheckRollup: rollup,
  };
  const {
    prAnswer = {
      data: {
        repository: {
          defaultBranchRef: { name: answers.defaultBranch ?? "main" },
          pullRequest: {
            ...pullRequest,
            ...answers.pr,
            commits: { nodes: [{ commit }] },
          },
        },
      },
    },
  } = answers;
  const files = { pr: prAnswer, rules, queued };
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
  stdout: `#7 is in the merge queue at ${head}, position 2\n`,
  stderr: "",
  calls: [readPullRequest, readRules, enqueue],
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

  it("leaves a pull request that is already in the queue where it is", () => {
    expect(land(["7"], { pr: { isInMergeQueue: true } })).toEqual({
      exitCode: 0,
      stdout: "#7 is already in the merge queue\n",
      stderr: "",
      calls: [readPullRequest],
    });
  });

  it("reads the rules of the default branch, whatever its name", () => {
    const answers = { defaultBranch: "team/x", pr: { baseRefName: "team/x" } };
    expect(land(["7"], answers)).toEqual({
      ...landed,
      calls: [readPullRequest, readRules.replace("main", "team%2Fx"), enqueue],
    });
  });

  const notKnownYet =
    "GitHub doesn't know yet if #7 can be merged. Try again in a moment";
  const queueOff =
    "the merge queue is off for main. An admin turns it on, see docs/new-project.md";
  const fork =
    "#7 comes from a fork. A person has to bring its commits into a branch of this repo";
  it.each<[string, Answers, string]>([
    ["a closed one", { pr: { state: "CLOSED" } }, "#7 is CLOSED, not open"],
    ["a merged one", { pr: { state: "MERGED" } }, "#7 is MERGED, not open"],
    ["a fork", { pr: { isCrossRepository: true } }, fork],
    ["an unknown origin", { pr: { isCrossRepository: null } }, fork],
    [
      "another base branch",
      { pr: { baseRefName: "release" } },
      "#7 goes into release, not into main",
    ],
    ["a queue that is off", { pr: { isMergeQueueEnabled: false } }, queueOff],
    ["an unknown queue", { pr: { isMergeQueueEnabled: null } }, queueOff],
    ["a draft", { pr: { isDraft: true } }, "#7 is a draft"],
    ["an unknown draft", { pr: { isDraft: null } }, "#7 is a draft"],
    [
      "a conflict",
      { pr: { mergeable: "CONFLICTING" } },
      "#7 has conflicts with main",
    ],
    ["an unknown merge", { pr: { mergeable: "UNKNOWN" } }, notKnownYet],
    [
      "checks of another commit",
      { checksOf: otherCommit },
      "GitHub is still reading the last push to #7. Try again in a moment",
    ],
  ])("refuses %s", (_, answers, reason) => {
    expect(land(["7"], answers)).toEqual(refused(reason, [readPullRequest]));
  });

  it("refuses when the last commit is not the reviewed one, even in the queue", () => {
    for (const isInMergeQueue of [false, true]) {
      expect(
        land(["7", "--head", otherCommit], { pr: { isInMergeQueue } }),
      ).toEqual(
        refused(
          `#7 is now at ${head}, not at the reviewed commit ${otherCommit}. Review the new commits`,
          [readPullRequest],
        ),
      );
    }
  });

  const missing = (...lines: string[]) =>
    `these checks have to pass first:\n${lines.map((line) => `  ${line}`).join("\n")}`;
  it.each<[string, Answers, string]>([
    [
      "a failed check",
      { checks: [job("CI", "Lint", "FAILURE"), ...others] },
      missing("Lint: failure"),
    ],
    [
      "a cancelled check",
      { checks: [job("CI", "Lint", "CANCELLED"), ...others] },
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
      { checks: [{ context: "Lint", state: "ERROR" }, ...others] },
      missing("Lint: error"),
    ],
    [
      "a commit without any check",
      { checks: null },
      missing(
        "Deploy preview: did not start",
        "Gate guard: did not start",
        "Lint: did not start",
      ),
    ],
    [
      "a failure in the last run of a workflow",
      { checks: [job("CI", "Lint", "FAILURE", 2), lint, ...others] },
      missing("Lint: failure"),
    ],
    [
      "a last run that has not reached the check yet",
      { checks: [lint, job("CI", "Test", null, 2), ...others] },
      missing("Lint: did not start"),
    ],
    [
      "a failure in another workflow with the same check",
      { checks: [lint, job("Other", "Lint", "FAILURE"), ...others] },
      missing("Lint: failure"),
    ],
    [
      "a failure hidden by a later run of another workflow",
      {
        checks: [
          job("CI", "Lint", "FAILURE"),
          job("Other", "Lint", "SUCCESS", 2),
          ...others,
        ],
      },
      missing("Lint: failure"),
    ],
    [
      "a failure hidden by a later run for another event",
      {
        checks: [
          job("CI", "Lint", "FAILURE"),
          job("CI", "Lint", "SUCCESS", 2, "push"),
          ...others,
        ],
      },
      missing("Lint: failure"),
    ],
    [
      "a commit status in place of the job",
      { checks: [{ context: "Lint", state: "SUCCESS" }, ...others] },
      missing("Lint: did not start"),
    ],
    [
      "a commit status in place of Gate guard",
      {
        checks: [
          lint,
          { context: "Gate guard", state: "SUCCESS" },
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
          jobWithoutWorkflowId("Lint", "FAILURE", 1),
          jobWithoutWorkflowId("Lint", "SUCCESS", 2),
          ...others,
        ],
      },
      "some checks have no workflow id, so a failure could hide behind a later pass",
    ],
    [
      "more checks than it reads",
      { moreChecks: true },
      "it has more than 100 checks, and this script reads 100",
    ],
    [
      "a branch that requires no checks",
      { rules: [mergeQueue] },
      "no ruleset requires any check, so nothing would test it",
    ],
  ])("refuses %s", (_, answers, reason) => {
    expect(land(["7"], answers)).toEqual(
      refused(`#7 is not ready: ${reason}`, [readPullRequest, readRules]),
    );
  });

  it("counts only the last run of a workflow", () => {
    const checks = [job("CI", "Lint", "CANCELLED"), ...others];
    checks.push(job("CI", "Lint", "SUCCESS", 2));
    expect(land(["7"], { checks })).toEqual(landed);
  });

  it("accepts a neutral check", () => {
    const checks = [job("CI", "Lint", "NEUTRAL"), ...others];
    expect(land(["7"], { checks })).toEqual(landed);
  });

  it("accepts a check of any app when the rule names none", () => {
    const rules = [mergeQueue, requiredChecks, requireAlso("Extra")];
    const status = { context: "Extra", state: "SUCCESS" };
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
        refused(`#7 is not ready: ${missing("Lint: did not start")}`, [
          readPullRequest,
          readRules,
        ]),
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
      "can't read pull request #7 and its checks",
      [readPullRequest],
    ],
    [
      "the rules",
      { rules: null },
      "can't read the rules of main",
      [readPullRequest, readRules],
    ],
    [
      "the queue",
      { queued: null },
      "GitHub didn't accept #7 in the merge queue",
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
    ["the queue", { queued: "" }, landed.calls],
    [
      "the place in the queue",
      { queued: { data: { enqueuePullRequest: null } } },
      landed.calls,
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
    const repo = join(folder, "repo");
    const script = join(repo, "scripts/land.sh");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    copyFileSync("scripts/land.sh", script);
    const shadows = [
      join(repo, "tools"),
      join(repo, "node_modules/.bin"),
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
