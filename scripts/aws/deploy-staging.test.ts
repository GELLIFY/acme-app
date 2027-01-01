import { describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { YAML } from "bun";

import { project } from "./shared";
import { stackName } from "./stage-names";

type Job = {
  needs?: string;
  if?: string;
  environment?: { name: string };
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  steps: {
    id?: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, string>;
    env?: Record<string, string>;
  }[];
};

// The script is inline in the workflow, so the tests run that text and not a copy of it
const text = readFileSync(".github/workflows/deploy-staging.yml", "utf8");
const workflow = YAML.parse(text) as {
  on: object;
  permissions: object;
  concurrency: object;
  jobs: { ready: Job; build: Job; release: Job };
};
const { ready, build, release } = workflow.jobs;

describe("whether staging exists", () => {
  const script = runInThisContext(
    `(async ({ github, context, core }) => {${ready.steps[0]?.with?.script}\n})`,
  ) as (tools: object) => Promise<void>;

  const fails = (status: number) => () =>
    Promise.reject(Object.assign(new Error(`HTTP ${status}`), { status }));

  /** What the job says when GitHub answers like this about the environment and its rules. */
  async function look(
    getEnvironment: () => Promise<unknown>,
    listDeploymentBranchPolicies: () => Promise<unknown> = fails(500),
  ) {
    const said = { ready: "", notices: [] as string[], errors: [] as string[] };
    await script({
      github: {
        rest: { repos: { getEnvironment, listDeploymentBranchPolicies } },
      },
      context: { repo: { owner: "acme", repo: "app" } },
      core: {
        setOutput: (_: string, value: string) => (said.ready = value),
        notice: (line: string) => said.notices.push(line),
        setFailed: (line: string) => said.errors.push(line),
      },
    });
    return said;
  }
  const environment =
    (deployment_branch_policy: object | null) => async () => ({
      data: { deployment_branch_policy },
    });
  const list = { protected_branches: false, custom_branch_policies: true };
  const rules =
    (...branch_policies: { name: string; type: string }[]) =>
    async () => ({ data: { branch_policies } });
  const main = { name: "main", type: "branch" };

  it("releases when main is the only branch", async () => {
    expect(await look(environment(list), rules(main))).toEqual({
      ready: "true",
      notices: [],
      errors: [],
    });
  });

  it("is green and says what to run when the environment is missing", async () => {
    const said = await look(fails(404));
    expect(said).toMatchObject({ ready: "false", errors: [] });
    expect(said.notices).toHaveLength(1);
    expect(said.notices[0]).toContain("pnpm aws github staging");
  });

  const onlyProtected = {
    protected_branches: true,
    custom_branch_policies: false,
  };
  // The list counts only when the environment uses it
  it.each([
    ["has no rule", null, [main]],
    ["takes protected branches only", onlyProtected, [main]],
    ["has an empty list", list, []],
    ["takes another branch too", list, [main, { ...main, name: "old" }]],
    ["takes only another branch", list, [{ ...main, name: "old" }]],
    ["takes only a tag called main", list, [{ ...main, type: "tag" }]],
  ])("fails when the environment %s", async (_, policy, kept) => {
    const said = await look(environment(policy), rules(...kept));
    expect(said).toMatchObject({ ready: "false", notices: [] });
    expect(said.errors).toHaveLength(1);
    expect(said.errors[0]).toContain("Run: pnpm aws github staging.");
  });

  // A release that silently doesn't happen would be worse than a failed run
  it.each([403, 500])("fails when GitHub answers %p", async (status) => {
    await expect(look(fails(status))).rejects.toThrow(`HTTP ${status}`);
  });

  it("fails when GitHub doesn't show the rules", async () => {
    await expect(look(environment(list), fails(404))).rejects.toThrow("404");
  });

  it("skips everything else, and never names the environment before", () => {
    expect(build.if).toBe("${{ needs.ready.outputs.ready == 'true' }}");
    expect([build.needs, release.needs]).toEqual(["ready", "build"]);
    expect(release.if).toBeUndefined();
    expect(ready.environment ?? build.environment).toBeUndefined();
  });
});

describe("what the jobs may do", () => {
  it("lets only the release sign in to AWS, in the environment staging", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(ready.permissions).toEqual({ actions: "read" });
    expect(build.permissions).toBeUndefined();
    expect(release.permissions).toEqual({
      contents: "read",
      "id-token": "write",
    });
    expect(release.environment?.name).toBe("staging");
    expect(JSON.stringify([ready, build])).not.toMatch(/secrets\.|aws-sign-in/);
  });

  it("takes the role that infra/stage.yaml gives to staging", () => {
    const { Resources } = YAML.parse(
      readFileSync("infra/stage.yaml", "utf8"),
    ) as { Resources: { GitHub: { Properties: { RoleName: string } } } };
    const signIn = release.steps.find((s) => s.uses?.includes("aws-sign-in"));
    // The action puts the project in front
    expect(`${project}-${signIn?.with?.role}`).toBe(
      Resources.GitHub.Properties.RoleName.replace(
        "${AWS::StackName}",
        stackName("staging"),
      ),
    );
  });

  it("uses other people's actions only by commit", () => {
    const used = Object.values(workflow.jobs)
      .flatMap(({ steps }) => steps.flatMap(({ uses }) => uses ?? []))
      .filter((action) => !action.startsWith("./"));
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe("which image staging ends on", () => {
  it("runs one at a time, and never stops a release", () => {
    expect(workflow.on).toEqual({
      push: { branches: ["main"] },
      workflow_dispatch: null,
    });
    expect(workflow.concurrency).toEqual({
      group: "deploy-staging-${{ github.ref }}",
      "cancel-in-progress": false,
    });
  });

  it("has time for the longest waits of a release, within one sign-in to AWS", () => {
    expect(release["timeout-minutes"]).toBeGreaterThan(45);
    expect(release["timeout-minutes"]).toBeLessThan(60);
  });

  it("builds the branch as it is now, and releases with the scripts of that commit", () => {
    expect(build.steps[0]?.with?.ref).toBe("${{ github.ref }}");
    expect(release.steps[0]?.with?.ref).toBe(
      "${{ needs.build.outputs.commit }}",
    );
  });

  it("checks the commit when only the release runs again", () => {
    const check = release.steps.findIndex((s) => s.env?.BUILT);
    expect(release.steps[check]?.if).toBe("${{ github.run_attempt > 1 }}");
    const signIn = release.steps.findIndex((s) =>
      s.uses?.includes("aws-sign-in"),
    );
    expect(check).toBeLessThan(signIn);
  });

  /** Runs that check like GitHub does, when `gh` prints `main` as the commit main is at. */
  function checkAgain(built: string, main: string) {
    const step = release.steps.find((s) => s.env?.BUILT);
    const folder = mkdtempSync(join(tmpdir(), "gh-"));
    try {
      // Answers only the right question, and fails without an answer, as `gh` does
      writeFileSync(
        join(folder, "gh"),
        `#!/bin/sh
[ "$*" = "api repos/acme/app/commits/heads/main --jq .sha" ] && [ -n "$MAIN" ] && echo "$MAIN"
`,
      );
      chmodSync(join(folder, "gh"), 0o755);
      const { exitCode, stdout } = Bun.spawnSync(
        ["bash", "-e", "-c", step?.run ?? "exit 99"],
        {
          env: {
            PATH: `${folder}:${process.env.PATH}`,
            GITHUB_REPOSITORY: "acme/app",
            GITHUB_REF_NAME: "main",
            BUILT: built,
            MAIN: main,
          },
        },
      );
      return { exitCode, said: stdout.toString() };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it("goes on when the image is still main's", () => {
    expect(checkAgain("abc", "abc")).toEqual({ exitCode: 0, said: "" });
  });

  it("stops when main has moved, and says how to release the last merge", () => {
    const { exitCode, said } = checkAgain("abc", "def");
    expect(exitCode).toBe(1);
    expect(said).toStartWith("::error::");
    expect(said).toContain("gh workflow run deploy-staging.yml --ref main");
  });

  it("stops when GitHub doesn't say where main is", () => {
    expect(checkAgain("abc", "").exitCode).not.toBe(0);
  });

  it("releases the digest that the registry gave", () => {
    const step = release.steps.find(({ id }) => id === "release");
    expect(step?.env).toEqual({ DIGEST: "${{ steps.push.outputs.digest }}" });
    expect(step?.run).toBe('pnpm aws release staging "$DIGEST"');
  });
});
