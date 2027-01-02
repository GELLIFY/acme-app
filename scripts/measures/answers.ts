import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Commit, Deployment, Gh, Run } from "./github";

// For the tests. What GitHub answered about a real repository on 2027-01-02, cut to a few pull
// requests and without anything about people. The edges that it didn't have are changes to this

type List<T> = {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
};
type QueueEvent = { __typename: string; createdAt: string; reason?: string };
type Check = {
  name: string;
  conclusion: string;
  startedAt: string;
  completedAt: string;
};
export type PullRequestAnswer = {
  number: number;
  baseRefName: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  mergeCommit: { message: string; committedDate: string } | null;
  firstCommit: { nodes: { commit: { authoredDate: string } }[] };
  lastCommit: {
    nodes: {
      commit: { statusCheckRollup: { contexts: List<Check> } | null };
    }[];
  };
  queueEvents: List<QueueEvent>;
  comments: List<{ body: string }>;
};
type Answer<T> = { data: { repository: T } };
export type Answers = {
  repository: Answer<{
    name: string;
    mergeQueue: { id: string } | null;
    environments: { nodes: { name: string }[] };
  }>;
  pullRequests: Answer<{ pullRequests: List<PullRequestAnswer> }>;
  commits: Answer<{ object: { history: List<Commit> } }>;
  deployments: Answer<{ deployments: List<Deployment> }>;
  workflows: { workflows: { path: string }[] };
  runs: { total_count: number; workflow_runs: Run[] };
};

export const recorded = (): Answers =>
  JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures/github.json"), "utf8"),
  );

export const pullRequestsOf = (answers: Answers) =>
  answers.pullRequests.data.repository.pullRequests.nodes;

/** The recorded pull request with this number. */
export function pullRequest(answers: Answers, number: number) {
  const found = pullRequestsOf(answers).find((pr) => pr.number === number);
  if (!found) throw new Error(`#${number} isn't in the recorded answers`);
  return found;
}

/** Which of the recorded answers belongs to a call. */
export function kindOf(args: string[]): keyof Answers | "compare" {
  const call = args.join(" ");
  if (call.includes("/compare/")) return "compare";
  if (call.includes("/runs?")) return "runs";
  if (call.includes("/actions/workflows?")) return "workflows";
  if (call.includes("deployments(")) return "deployments";
  if (call.includes("history(")) return "commits";
  return call.includes("pullRequests(") ? "pullRequests" : "repository";
}

/** A `gh` that gives these answers. Of the commits it is asked about, only `onMain` are on main. */
export function fakeGh(answers: Answers, onMain: string[] = []): Gh {
  return (args) => {
    const kind = kindOf(args);
    if (kind !== "compare") return JSON.stringify(answers[kind]);
    const on = onMain.some((sha) => args.join(" ").includes(`/${sha}...`));
    // What GitHub says for a commit that a branch has and main doesn't
    return JSON.stringify({ status: on ? "ahead" : "diverged" });
  };
}
