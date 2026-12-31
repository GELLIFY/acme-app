import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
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
const pullRequest = {
  id: "PR_kwDOL5SfIc8AAAABb8qFIA",
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  headRefOid: head,
  baseRefName: "main",
  isInMergeQueue: false,
  isMergeQueueEnabled: true,
};
const rules = [
  { type: "merge_queue", parameters: { merge_method: "SQUASH" } },
  {
    type: "required_status_checks",
    parameters: {
      strict_required_status_checks_policy: false,
      required_status_checks: [
        { context: "Lint", integration_id: 15368 },
        { context: "Gate guard", integration_id: 15368 },
        { context: "Deploy preview", integration_id: 15368 },
      ],
    },
  },
];
const checks = [
  { bucket: "pass", name: "Lint" },
  { bucket: "pass", name: "Gate guard" },
  { bucket: "skipping", name: "Deploy preview" },
  // Not required, so it doesn't count
  { bucket: "fail", name: "Audit" },
];
const queued = {
  data: { enqueuePullRequest: { mergeQueueEntry: { position: 2 } } },
};

const fakeGh = `#!/usr/bin/env bash
here=$(dirname "$0")
echo "$*" | tr '\\n' ' ' >>"$here/calls"
echo >>"$here/calls"
case "$*" in
  *enqueuePullRequest*) answer=queued ;;
  "api graphql"*) answer=pr ;;
  "api repos/{owner}/{repo}/rules/branches/main?per_page=100") answer=rules ;;
  "pr checks 7 --json name,bucket") answer=checks ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
[ -e "$here/$answer" ] || { echo "gh: refused" >&2; exit 1; }
cat "$here/$answer"
`;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "land-"));
  writeFileSync(join(folder, "gh"), fakeGh);
  chmodSync(join(folder, "gh"), 0o755);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

type Answers = {
  pr?: Partial<typeof pullRequest>;
  rules?: unknown[];
  /** `null` is a `gh` that fails */
  checks?: { bucket: string; name: string }[] | null;
  queued?: null;
};

/** What `pnpm land` does with these answers from GitHub */
function land(args: string[], answers: Answers = {}) {
  const files = {
    pr: {
      data: {
        repository: { pullRequest: { ...pullRequest, ...answers.pr } },
      },
    },
    rules: answers.rules ?? rules,
    checks: answers.checks === undefined ? checks : answers.checks,
    queued: answers.queued === undefined ? queued : answers.queued,
  };
  for (const [name, content] of Object.entries(files)) {
    if (content) writeFileSync(join(folder, name), JSON.stringify(content));
  }
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    ["bash", "scripts/land.sh", ...args],
    { env: { ...process.env, PATH: `${folder}:${process.env.PATH}` } },
  );
  const log = join(folder, "calls");
  const calls = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n")
    : [];
  return {
    exitCode,
    output: stdout.toString() + stderr.toString(),
    calls,
    mutations: calls.filter((call) => call.includes("mutation")),
  };
}

const withCheck = (name: string, bucket: string) =>
  checks.map((check) => (check.name === name ? { name, bucket } : check));

describe("pnpm land", () => {
  it("puts a pull request that is ready in the queue, at the commit it looked at", () => {
    const { exitCode, output, mutations } = land(["7"]);
    expect(output).toBe(`#7 is in the merge queue at ${head}, position 2\n`);
    expect(exitCode).toBe(0);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toContain(`-f id=${pullRequest.id} -f head=${head} `);
    expect(mutations[0]).toContain("expectedHeadOid: $head");
  });

  it("accepts the reviewed commit when it is still the last one", () => {
    expect(land(["7", "--head", head]).mutations).toHaveLength(1);
  });

  it("leaves a pull request that is already in the queue where it is", () => {
    const result = land(["7"], { pr: { isInMergeQueue: true } });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("already in the merge queue");
    expect(result.mutations).toEqual([]);
  });

  const refusals: [string, Answers, string][] = [
    ["a draft", { pr: { isDraft: true } }, "#7 is a draft"],
    ["a closed one", { pr: { state: "MERGED" } }, "#7 is not open"],
    ["a conflict", { pr: { mergeable: "CONFLICTING" } }, "conflicts with main"],
    [
      "an unknown state",
      { pr: { mergeable: "UNKNOWN" } },
      "doesn't know yet if #7",
    ],
    [
      "a queue that is off",
      { pr: { isMergeQueueEnabled: false } },
      "the merge queue is off for main",
    ],
    [
      "a branch that requires no checks",
      { rules: rules.slice(0, 1) },
      "requires any check",
    ],
    ["a failed check", { checks: withCheck("Lint", "fail") }, "  Lint: fail\n"],
    [
      "a cancelled check",
      { checks: withCheck("Lint", "cancel") },
      "  Lint: cancel\n",
    ],
    [
      "a check that is still running",
      { checks: withCheck("Lint", "pending") },
      "  Lint: pending\n",
    ],
    [
      "a check that failed in one of two runs",
      { checks: [...checks, { name: "Lint", bucket: "fail" }] },
      "  Lint: fail\n",
    ],
    [
      "a check that never started",
      { checks: checks.filter(({ name }) => name !== "Gate guard") },
      "  Gate guard: did not start\n",
    ],
    [
      "a pull request without any check",
      { checks: null },
      "  Lint: did not start\n",
    ],
  ];
  it.each(refusals)("refuses %s", (_, answers, message) => {
    const { exitCode, output, mutations } = land(["7"], answers);
    expect(output).toContain("Not landed: ");
    expect(output).toContain(message);
    expect(exitCode).toBe(1);
    expect(mutations).toEqual([]);
  });

  it("refuses when the last commit is not the reviewed one", () => {
    const { exitCode, output, mutations } = land([
      "7",
      "--head",
      "a".repeat(40),
    ]);
    expect(output).toContain(`#7 is now at ${head}`);
    expect(exitCode).toBe(1);
    expect(mutations).toEqual([]);
  });

  it("fails when GitHub refuses the pull request", () => {
    const { exitCode, output } = land(["7"], { queued: null });
    expect(output).toContain("GitHub didn't accept #7");
    expect(exitCode).toBe(1);
  });

  it.each([
    [[]],
    [["main"]],
    [["https://github.com/other/repo/pull/7"]],
    [["7", "--admin"]],
    [["--admin", "7"]],
    [["7", "8"]],
    [["7", "--head"]],
    [["7", "--head", ""]],
    [["7", "--head", head.slice(0, 7)]],
    [["7", "--head", head, "--admin"]],
    [["7", "--squash", head]],
  ])("refuses the arguments %j before it asks GitHub anything", (args) => {
    const { exitCode, output, calls } = land(args);
    expect(output).toContain("Usage: pnpm land");
    expect(exitCode).toBe(1);
    expect(calls).toEqual([]);
  });
});
