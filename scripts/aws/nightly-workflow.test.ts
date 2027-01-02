import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { YAML } from "bun";

type Job = {
  needs?: string;
  if?: string;
  environment?: { name: string; deployment: boolean };
  "timeout-minutes": number;
  permissions?: Record<string, string>;
  steps: {
    uses?: string;
    run?: string;
    with?: Record<string, string | number>;
  }[];
};

// The script is inline in the workflow, so the tests run that text and not a copy of it
const workflow = YAML.parse(
  readFileSync(".github/workflows/nightly.yml", "utf8"),
) as {
  on: object;
  permissions: object;
  concurrency: object;
  jobs: { ready: Job; build: Job; trial: Job };
};
const { ready, build, trial } = workflow.jobs;

describe("whether the role exists", () => {
  const script = runInThisContext(
    `(async ({ github, context, core }) => {${ready.steps[0]?.with?.script}\n})`,
  ) as (tools: object) => Promise<void>;

  const fails = (status: number) => () =>
    Promise.reject(Object.assign(new Error(`HTTP ${status}`), { status }));

  /** What the job says when GitHub answers like this about the environment and its rules. */
  async function look(
    getEnvironment: (where: object) => Promise<unknown>,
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
  const environment = (custom_branch_policies: boolean) => async () => ({
    data: { deployment_branch_policy: { custom_branch_policies } },
  });
  const rules =
    (...branch_policies: { name: string; type: string }[]) =>
    async () => ({ data: { branch_policies } });
  const main = { name: "main", type: "branch" };

  it("tries the stages when main is the only branch", async () => {
    expect(await look(environment(true), rules(main))).toEqual({
      ready: "true",
      notices: [],
      errors: [],
    });
  });

  it("is green and says in one line what to run when there is no role", async () => {
    const said = await look(async (where) => {
      expect(where).toMatchObject({ environment_name: "nightly" });
      return fails(404)();
    });
    expect(said).toMatchObject({ ready: "false", errors: [] });
    expect(said.notices).toHaveLength(1);
    expect(said.notices[0]).toContain("run: pnpm aws nightly.");
  });

  it.each([
    ["doesn't use its list", false, [main]],
    ["has an empty list", true, []],
    ["takes another branch too", true, [main, { ...main, name: "old" }]],
    ["takes only a tag called main", true, [{ ...main, type: "tag" }]],
  ])("fails when the environment %s", async (_, limited, kept) => {
    const said = await look(environment(limited), rules(...kept));
    expect(said).toMatchObject({ ready: "false", notices: [] });
    expect(said.errors).toHaveLength(1);
  });

  it("fails when GitHub doesn't answer, instead of trying nothing for weeks", async () => {
    await expect(look(fails(500))).rejects.toThrow("500");
    await expect(look(environment(true), fails(403))).rejects.toThrow("403");
  });

  it("skips everything else, and never names the environment before", () => {
    expect(build.if).toBe("${{ needs.ready.outputs.ready == 'true' }}");
    expect([build.needs, trial.needs]).toEqual(["ready", "build"]);
    expect(trial.if).toBeUndefined();
    expect(ready.environment ?? build.environment).toBeUndefined();
  });
});

describe("the trial", () => {
  const signIn = trial.steps.find((s) => s.uses?.includes("aws-sign-in"));

  it("runs every night and by hand, one at a time, and none is stopped", () => {
    expect(workflow.on).toEqual({
      schedule: [{ cron: expect.stringMatching(/^\d+ \d+ \* \* \*$/) }],
      workflow_dispatch: null,
    });
    expect(workflow.concurrency).toEqual({
      group: "nightly-${{ github.ref }}",
      "cancel-in-progress": false,
    });
  });

  it("is the only job that can sign in to AWS", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(ready.permissions).toEqual({ actions: "read" });
    expect(build.permissions).toBeUndefined();
    expect(trial.permissions).toEqual({
      contents: "read",
      "id-token": "write",
    });
    expect(trial.environment?.name).toBe("nightly");
    expect(signIn?.with?.role).toBe("nightly-github");
    expect(JSON.stringify([ready, build])).not.toMatch(/secrets\.|aws-sign-in/);
  });

  it("ends before its sign-in does, or it couldn't remove what it made", () => {
    const seconds = Number(signIn?.with?.seconds);
    expect(trial["timeout-minutes"] * 60).toBeLessThan(seconds);
  });

  it("uses a stage that can only be a trial's", () => {
    const last = trial.steps.at(-1)?.run;
    expect(last).toBe("pnpm aws trial night-main image.tar");
  });

  it("uses other people's actions only by commit", () => {
    const used = [ready, build, trial]
      .flatMap(({ steps }) => steps.flatMap(({ uses }) => uses ?? []))
      .filter((action) => !action.startsWith("./"));
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });
});

it("other workflows still sign in to AWS for an hour", () => {
  const action = YAML.parse(
    readFileSync(".github/workflows/aws-sign-in/action.yml", "utf8"),
  ) as { inputs: { seconds: { default: string } } };
  expect(action.inputs.seconds.default).toBe("3600");
});
