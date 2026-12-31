import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { YAML } from "bun";

type ChangedFile = { filename: string; previous_filename?: string };

// The script is inline in the workflow, so the tests run that text and not a copy of it
const workflow = YAML.parse(
  readFileSync(".github/workflows/deploy-preview.yml", "utf8"),
) as {
  on: { pull_request: { types: string[] }; merge_group: null };
  concurrency: { group: string; "cancel-in-progress": string };
  jobs: {
    preview_needed: {
      name: string;
      if?: string;
      permissions: unknown;
      outputs: unknown;
      steps: { id: string; uses: string; with: { script: string } }[];
    };
    deploy: { name: string; needs: string; if: string };
  };
};
const { preview_needed: decision, deploy } = workflow.jobs;
const script = runInThisContext(
  `(async ({ github, context, core }) => {${decision.steps[0]?.with.script}\n})`,
) as (tools: object) => Promise<void>;

/** The `needed` output for this event, when GitHub has this pull request and these files. */
async function decide(
  payload: object,
  current?: object,
  files: ChangedFile[] = [],
) {
  const outputs: Record<string, string> = {};
  await script({
    github: {
      rest: { pulls: { get: async () => ({ data: current }), listFiles: {} } },
      paginate: async () => files,
    },
    context: { repo: { owner: "acme", repo: "app" }, payload },
    core: {
      setOutput: (name: string, value: string) => {
        outputs[name] = value;
      },
      notice: () => {},
    },
  });
  return outputs.needed;
}

const changed = (...paths: string[]) => paths.map((filename) => ({ filename }));

function pullRequest({
  action = "synchronize",
  state = "open",
  labels = [] as string[],
  from = "acme/app" as string | null,
  branch = "feature",
  files = changed("src/main.tsx"),
  changedFiles = undefined as number | undefined,
}) {
  const current = {
    state,
    changed_files: changedFiles ?? files.length,
    labels: labels.map((name) => ({ name })),
    head: { ref: branch, repo: from === null ? null : { full_name: from } },
  };
  // The event itself is out of date, to prove that its labels don't count
  const pull_request = { number: 1, labels: [], state: "open" };
  return decide({ action, pull_request }, current, files);
}

const migration = "src/server/db/migrations/0001_new.sql";
// Each of these alone would get a preview
const reasons = { labels: ["preview"], files: changed(migration) };

describe("preview needed", () => {
  it("deploys with the label only", async () => {
    expect(await pullRequest({ labels: ["bug", "preview"] })).toBe("true");
    expect(await pullRequest({ labels: ["bug"] })).toBe("false");
  });

  it.each([
    migration,
    "infra/template.yaml",
    "scripts/aws.ts",
    "scripts/aws/pool.ts",
    ".github/workflows/deploy-preview.yml",
    ".github/workflows/deploy-production.yml",
    ".github/workflows/rollback-production.yml",
    ".github/workflows/preview-pool.yml",
    ".github/workflows/aws-sign-in/action.yml",
    ".github/workflows/setup/action.yml",
    "src/server/lambda.ts",
    "src/server/lambda-settings.ts",
    "src/server/db/dsql.ts",
    "vite.aws.config.ts",
  ])("deploys a change to %s", async (path) => {
    const files = changed("src/main.tsx", path);
    expect(await pullRequest({ files })).toBe("true");
  });

  it("deploys when such a file moves away", async () => {
    const files = [
      { filename: "old/a.yaml", previous_filename: "infra/a.yaml" },
    ];
    expect(await pullRequest({ files })).toBe("true");
  });

  it("deploys nothing for other files", async () => {
    const files = changed(
      "src/server/db/schema/todos.ts",
      "src/infra/a.ts",
      "scripts/aws.ts.md",
      "scripts/dev.ts",
      "src/server/lambda.test.ts",
      "vite.config.ts",
      "package.json",
      "pnpm-lock.yaml",
      ".github/workflows/ci.yml",
      "docs/agents/aws.md",
    );
    expect(await pullRequest({ files })).toBe("false");
  });

  it("deploys when GitHub doesn't list every file", async () => {
    expect(await pullRequest({ changedFiles: 3001 })).toBe("true");
  });

  it.each([
    ["a fork", { from: "someone/app" }],
    ["a deleted fork", { from: null }],
    ["Renovate", { branch: "renovate/react" }],
    ["a pull request that closes", { action: "closed" }],
    ["a closed one that gets a label", { action: "labeled", state: "closed" }],
  ])("never deploys %s", async (_, pr) => {
    expect(await pullRequest({ ...reasons, changedFiles: 3001, ...pr })).toBe(
      "false",
    );
  });

  it("deploys nothing in the merge queue", async () => {
    expect(await decide({ action: "checks_requested", merge_group: {} })).toBe(
      "false",
    );
  });

  it("always reports, and the deploy follows its answer", () => {
    expect(workflow.on).toHaveProperty("merge_group");
    expect(workflow.on.pull_request.types).toEqual(
      expect.arrayContaining(["labeled", "unlabeled", "closed"]),
    );
    // Without the ref, all merge groups would stop each other
    expect(workflow.concurrency.group).toContain("|| github.ref");
    expect(workflow.concurrency["cancel-in-progress"]).toContain(
      "github.event.action != 'unlabeled'",
    );
    // The names that the merge queue requires
    expect([decision.name, deploy.name]).toEqual([
      "Preview needed",
      "Deploy preview",
    ]);
    expect(decision.if).toBeUndefined();
    expect(decision.steps[0]?.id).toBe("decide");
    expect(decision.outputs).toEqual({
      needed: "${{ steps.decide.outputs.needed }}",
    });
    expect(deploy.needs).toBe("preview_needed");
    expect(deploy.if).toBe("needs.preview_needed.outputs.needed == 'true'");
  });

  it("only reads the pull request, and never checks out its code", () => {
    expect(decision.permissions).toEqual({ "pull-requests": "read" });
    expect(decision.steps).toHaveLength(1);
    expect(decision.steps[0]?.uses).toMatch(
      /^actions\/github-script@[0-9a-f]{40}$/,
    );
    expect(decision.steps[0]?.with.script).not.toContain("${{");
  });
});
