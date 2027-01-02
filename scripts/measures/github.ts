import { execFileSync } from "node:child_process";

/** Runs `gh` with these arguments and returns what it prints. Throws when it fails. */
export type Gh = (args: string[]) => string;

export const runGh: Gh = (args) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // A page of pull requests with their comments can be several MB
    maxBuffer: 256 * 1024 * 1024,
  });

export type Period = { from: Date; end: Date };

type Page<T> = {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
};
type Comment = { body: string };
type QueueEvent = {
  __typename: "AddedToMergeQueueEvent" | "RemovedFromMergeQueueEvent";
  createdAt: string;
  reason?: string | null;
};
type Check = {
  name?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
};
type LastCommit = {
  nodes: {
    commit: { statusCheckRollup: { contexts: Page<Check> } | null };
  }[];
};
type PullRequestAnswer = {
  number: number;
  baseRefName: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  mergeCommit: { message: string; committedDate: string } | null;
  firstCommit: { nodes: { commit: { authoredDate: string } }[] };
  lastCommit: LastCommit;
  queueEvents: Page<QueueEvent>;
  comments: Page<Comment>;
};

export type PullRequest = Omit<
  PullRequestAnswer,
  "firstCommit" | "lastCommit" | "queueEvents" | "comments"
> & {
  firstCommitAt: string | undefined;
  checks: Check[];
  queueEvents: QueueEvent[];
  comments: string[];
};
export type Commit = {
  oid: string;
  message: string;
  committedDate: string;
  associatedPullRequests: {
    nodes: { merged: boolean; baseRefName: string }[];
  };
};
export type Deployment = {
  createdAt: string;
  commit: { committedDate: string } | null;
  statuses: { nodes: { state: string; createdAt: string }[] };
};
export type Run = { id: number; conclusion: string | null };

/** What GitHub knows about the period, before anything is counted. */
export type Facts = {
  repository: string;
  branch: string;
  hasQueue: boolean;
  hasStaging: boolean;
  /** Undefined when the project has no workflow `ci.yml`. */
  ciRuns: Run[] | undefined;
  pullRequests: PullRequest[];
  commits: Commit[];
  /** Of `staging`, from the newest to at least one from before the period, if there is one. */
  deployments: Deployment[];
  /** If a commit with this sha is part of the main branch. */
  isOnMain: (sha: string) => boolean;
};

// Nothing here asks who did something: no author, no actor, no login
const pageInfo = "pageInfo { hasNextPage endCursor }";
/** The lists of a pull request. `after` is where the page starts, and is null for the first one. */
const lists = {
  comments: (after: string) =>
    `comments(first: 100, after: ${after}) { ${pageInfo} nodes { body } }`,
  queueEvents: (after: string) =>
    `queueEvents: timelineItems(first: 50, after: ${after}, itemTypes: [
      ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT
    ]) { ${pageInfo} nodes {
      __typename
      ... on AddedToMergeQueueEvent { createdAt }
      ... on RemovedFromMergeQueueEvent { createdAt reason }
    } }`,
  lastCommit: (after: string) =>
    `lastCommit: commits(last: 1) { nodes { commit { statusCheckRollup {
      contexts(first: 100, after: ${after}) { ${pageInfo} nodes {
        ... on CheckRun { name conclusion startedAt completedAt }
      } }
    } } } }`,
};

export function readFacts(run: Gh, { from, end }: Period): Facts {
  /** `what` is how an error names the call. */
  const ask = (what: string, args: string[]) => {
    let answer: string;
    try {
      answer = run(args);
    } catch (error) {
      const { stderr, message } = error as Error & { stderr?: string };
      throw new Error(
        `gh ${args.slice(0, 2).join(" ")} failed, asking for ${what}: ${(stderr || message).trim().replace(/\s*\n\s*/g, " ")}`,
      );
    }
    try {
      return JSON.parse(answer);
    } catch {
      throw new Error(
        `gh ${args.slice(0, 2).join(" ")} gave an answer that isn't JSON, asking for ${what}`,
      );
    }
  };
  // gh fills in {owner} and {repo} from the folder it runs in, or from GH_REPO
  const graphql = <T>(
    what: string,
    query: string,
    variables: Record<string, string | number | null> = {},
  ): T => {
    const types: Record<string, string> = { number: "Int!", branch: "String!" };
    const given = Object.entries(variables).filter(([, value]) => value);
    const declared = given.map(
      ([key]) => `, $${key}: ${types[key] ?? "String"}`,
    );
    return ask(what, [
      "api",
      "graphql",
      "-F",
      "owner={owner}",
      "-F",
      "repo={repo}",
      // -F makes a number of a number, and -f keeps a cursor that looks like one a text
      ...given.flatMap(([key, value]) => [
        typeof value === "number" ? "-F" : "-f",
        `${key}=${value}`,
      ]),
      "-f",
      `query=query($owner: String!, $repo: String!${declared.join("")}) {
        repository(owner: $owner, name: $repo) { ${query} } }`,
    ]).data.repository;
  };

  /** Every page of a list, until `enough` says that the rest is older than the period. */
  function readPages<T>(
    read: (after: string | null, page: number) => Page<T>,
    enough: (last: T) => boolean = () => false,
  ): T[] {
    const all: T[] = [];
    let after: string | null = null;
    for (let page = 1; ; page++) {
      const { nodes, pageInfo: info }: Page<T> = read(after, page);
      all.push(...nodes);
      const last = nodes.at(-1);
      if (!info.hasNextPage || !last || enough(last)) return all;
      after = info.endCursor;
    }
  }
  const cursor = (after: string | null) => (after ? "$after" : "null");
  const isOlder = (date: string) => new Date(date) < from;

  const repository = graphql<{
    name: string;
    defaultBranchRef: { name: string };
    mergeQueue: { id: string } | null;
    environments: { nodes: { name: string }[] };
  }>(
    "the repository",
    `name defaultBranchRef { name } mergeQueue { id }
     environments(first: 1, names: ["staging"]) { nodes { name } }`,
  );
  const branch = repository.defaultBranchRef.name;

  /** The rest of a list that is longer than what came with its pull request. */
  function complete<T>(
    number: number,
    list: keyof typeof lists,
    first: Page<T>,
    pick: (answer: PullRequestAnswer) => Page<T> | undefined,
  ): T[] {
    if (!first.pageInfo.hasNextPage) return first.nodes;
    return readPages((after, page) => {
      if (page === 1) return first;
      const answer = graphql<{ pullRequest: PullRequestAnswer }>(
        `${list} of #${number}, page ${page}`,
        `pullRequest(number: $number) { ${lists[list]("$after")} }`,
        { number, after },
      );
      const next = pick(answer.pullRequest);
      if (!next) throw new Error(`GitHub lost the ${list} of #${number}`);
      return next;
    });
  }
  const checksOf = (answer: PullRequestAnswer) =>
    answer.lastCommit.nodes[0]?.commit.statusCheckRollup?.contexts;

  // In any state: one that the queue refused stays open. Whatever happened to a pull request in the
  // period updated it, so the ones that were last updated before it can't count
  const pullRequests = readPages<PullRequestAnswer>(
    (after, page) =>
      graphql<{ pullRequests: Page<PullRequestAnswer> }>(
        `the pull requests, page ${page}`,
        `pullRequests(first: 25, after: ${cursor(after)},
          orderBy: { field: UPDATED_AT, direction: DESC }) { ${pageInfo} nodes {
            number baseRefName updatedAt closedAt mergedAt
            mergeCommit { message committedDate }
            firstCommit: commits(first: 1) { nodes { commit { authoredDate } } }
            ${Object.values(lists)
              .map((list) => list("null"))
              .join("\n")}
          } }`,
        { after },
      ).pullRequests,
    (last) => isOlder(last.updatedAt),
  ).map((answer): PullRequest => {
    const { firstCommit, lastCommit: _, ...rest } = answer;
    const { number } = answer;
    const checks = checksOf(answer);
    return {
      ...rest,
      firstCommitAt: firstCommit.nodes[0]?.commit.authoredDate,
      queueEvents: complete(
        number,
        "queueEvents",
        answer.queueEvents,
        (next) => next.queueEvents,
      ),
      comments: complete(
        number,
        "comments",
        answer.comments,
        (next) => next.comments,
      ).map(({ body }) => body),
      checks: checks ? complete(number, "lastCommit", checks, checksOf) : [],
    };
  });

  const commits = readPages<Commit>(
    (after, page) =>
      graphql<{ object: { history: Page<Commit> } }>(
        `the commits on ${branch}, page ${page}`,
        `object(expression: $branch) { ... on Commit {
          history(first: 100, after: ${cursor(after)},
            since: "${from.toISOString()}", until: "${end.toISOString()}") {
            ${pageInfo} nodes { oid message committedDate
              associatedPullRequests(first: 10) { nodes { merged baseRefName } } }
          } } }`,
        { branch: `refs/heads/${branch}`, after },
      ).object.history,
  );

  const hasStaging = repository.environments.nodes.length > 0;
  const deployments = hasStaging
    ? readPages<Deployment>(
        (after, page) =>
          graphql<{ deployments: Page<Deployment> }>(
            `the releases to staging, page ${page}`,
            `deployments(first: 50, after: ${cursor(after)}, environments: ["staging"],
              orderBy: { field: CREATED_AT, direction: DESC }) { ${pageInfo} nodes {
                createdAt commit { committedDate }
                statuses(first: 100) { nodes { state createdAt } }
              } }`,
            { after },
          ).deployments,
        (last) => isOlder(last.createdAt),
      )
    : [];

  const { workflows } = ask("the workflows", [
    "api",
    "repos/{owner}/{repo}/actions/workflows?per_page=100",
  ]) as { workflows: { path: string }[] };
  const hasCi = workflows.some(
    ({ path }) => path === ".github/workflows/ci.yml",
  );

  function readRuns(): Run[] {
    // Without `event`, a pull request from a branch of a fork that is also called main counts too
    const query = new URLSearchParams({
      branch,
      event: "push",
      // Both ends count
      created: `${seconds(from)}..${seconds(new Date(end.getTime() - 1000))}`,
      per_page: "100",
    });
    const runs: Run[] = [];
    // From the first page. GitHub lists 1,000 runs at most, and the page after them says there are none
    let total: number | undefined;
    for (let page = 1; ; page++) {
      const answer = ask(`the runs of CI on ${branch}, page ${page}`, [
        "api",
        `repos/{owner}/{repo}/actions/workflows/ci.yml/runs?${query}&page=${page}`,
      ]) as { total_count: number; workflow_runs: Run[] };
      runs.push(...answer.workflow_runs);
      total ??= answer.total_count;
      if (runs.length >= total) return runs;
      if (answer.workflow_runs.length === 0) {
        throw new Error(
          `GitHub listed ${runs.length} of ${total} runs of CI on ${branch}. Choose a shorter period.`,
        );
      }
    }
  }

  return {
    repository: repository.name,
    branch,
    hasQueue: repository.mergeQueue !== null,
    hasStaging,
    ciRuns: hasCi ? readRuns() : undefined,
    pullRequests,
    commits,
    deployments,
    isOnMain: (sha) => {
      try {
        const { status } = ask(`if ${sha} is on ${branch}`, [
          "api",
          `repos/{owner}/{repo}/compare/${sha}...${encodeURIComponent(branch)}?per_page=1`,
          "--jq",
          "{status}",
        ]);
        return status === "ahead" || status === "identical";
      } catch (error) {
        // A commit that only ever was on someone's machine
        if (String(error).includes("HTTP 404")) return false;
        throw error;
      }
    },
  };
}

const seconds = (date: Date) => date.toISOString().replace(".000Z", "Z");
