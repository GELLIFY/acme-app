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
import { runInNewContext } from "node:vm";
import { YAML } from "bun";

import { project } from "./shared";
import { stackName } from "./stage-names";

type Step = {
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
};
type Job = {
  needs?: string | string[];
  if?: string;
  environment?: { name: string; deployment?: boolean };
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  env?: Record<string, string>;
  uses?: string;
  steps?: Step[];
};
type Workflow = {
  on: { workflow_dispatch: unknown };
  permissions: object;
  concurrency: object;
  jobs: Record<string, Job>;
};
const read = (file: string) =>
  YAML.parse(readFileSync(`.github/workflows/${file}`, "utf8")) as Workflow;
const promote = read("promote.yml");
const staging = read("deploy-staging.yml");
const { ready, source, release } = promote.jobs as Record<
  "ready" | "source" | "release",
  Job
>;
const signsIn = ({ steps = [] }: Job) =>
  steps.find(({ uses }) => uses?.endsWith("/aws-sign-in"));

/** Runs the shell text of a step like GitHub does, and gives what it said and what it put out. */
function runStep(step: Step | undefined, env: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), "step-"));
  const file = join(folder, "output");
  writeFileSync(file, "");
  try {
    const { exitCode, stdout } = Bun.spawnSync(
      ["bash", "-e", "-c", step?.run ?? "exit 99"],
      { env: { PATH: process.env.PATH, GITHUB_OUTPUT: file, ...env } },
    );
    return {
      exitCode,
      said: stdout.toString().trim(),
      output: readFileSync(file, "utf8").trim(),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Whether a job with this `if` runs. JavaScript reads these expressions like GitHub, apart from letter
 * case: to GitHub `TRUE` == `true`, and here it isn't.
 */
const runs = ({ if: condition = "" }: Job, context: object) =>
  Boolean(
    runInNewContext(condition.replace(/^\$\{\{(.*)\}\}$/, "$1"), context),
  );

describe("whether there is a stage production", () => {
  /** Like `gh`, when GitHub has these environments. */
  const look = (PRODUCTION_STAGE: string, environments = "staging") => {
    const folder = mkdtempSync(join(tmpdir(), "gh-"));
    try {
      const gh = join(folder, "gh");
      const path = `repos/acme/app/environments/${environments}`;
      writeFileSync(gh, `#!/bin/sh\n[ "$*" = "api --silent ${path}" ]\n`);
      chmodSync(gh, 0o755);
      return runStep(ready.steps?.[0], {
        PRODUCTION_STAGE,
        GITHUB_REPOSITORY: "acme/app",
        PATH: `${folder}:${process.env.PATH}`,
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it("goes on when the variable says so", () => {
    expect(look("true")).toEqual({
      exitCode: 0,
      said: "",
      output: "ready=true",
    });
  });

  // GitHub gives an empty text for a variable that isn't there
  it.each(["", "false", "1"])(
    "is green with one line when it is %p",
    (value) => {
      const { exitCode, said, output } = look(value);
      expect([exitCode, output]).toEqual([0, "ready=false"]);
      expect(said).toStartWith("::notice::");
      expect(said).not.toContain("\n");
      expect(said).toContain("pnpm aws github production");
    },
  );

  // Naming it in a job would create it without rules, and then every release to staging would stop
  it("is red when there is no environment staging to read from", () => {
    const { exitCode, said, output } = look("true", "other");
    expect([exitCode, output]).toEqual([1, ""]);
    expect(said).toStartWith("::error::");
  });

  it("doesn't look at the environment production, which can be there without the stage", () => {
    expect(ready.environment).toBeUndefined();
    expect(ready.permissions).toEqual({ actions: "read" });
    expect(ready.steps?.[0]?.env?.PRODUCTION_STAGE).toBe(
      "${{ vars.PRODUCTION_STAGE }}",
    );
    expect(ready.steps?.[0]?.run).not.toContain("environments/production");
  });
});

describe("which jobs run", () => {
  const after = (ready: string) => ({
    needs: { ready: { outputs: { ready } } },
  });

  it("none that signs in to AWS without a stage production", () => {
    expect(runs(source, after("false"))).toBe(false);
    expect(runs(source, after("true"))).toBe(true);
  });

  it("releases only what it read from staging", () => {
    // Without an `if`, GitHub skips it when `source` fails, is cancelled or is skipped
    expect([release.needs, release.if]).toEqual(["source", undefined]);
    expect(release.env).toEqual({
      DIGEST: "${{ needs.source.outputs.digest }}",
    });
    expect(release.steps?.at(-1)?.run).toBe(
      'pnpm aws release production "$DIGEST"',
    );
  });

  it("lets nobody who starts it by hand choose the image", () => {
    // No inputs
    expect(promote.on.workflow_dispatch).toBeNull();
    expect(source.steps?.at(-1)?.run).toBe("pnpm aws running staging");
  });

  it("builds nothing", () => {
    expect(JSON.stringify(promote.jobs)).not.toMatch(/docker|build|artifact/);
  });
});

describe("what the jobs may do", () => {
  // From a branch GitHub refuses the environment, and AWS the role
  it("signs in only in the environment of the role it takes", () => {
    for (const [job, stage] of [
      [source, "staging"],
      [release, "production"],
    ] as const) {
      expect(job.environment?.name).toBe(stage);
      // The action puts the project in front
      expect(`${project}-${signsIn(job)?.with?.role}`).toBe(
        `${stackName(stage)}-github`,
      );
      expect(job.permissions).toEqual({
        contents: "read",
        "id-token": "write",
      });
    }
    expect(signsIn(ready)).toBeUndefined();
    expect(promote.permissions).toEqual({ contents: "read" });
  });

  it("shows no release to staging where it only reads", () => {
    expect(source.environment?.deployment).toBe(false);
    expect(release.environment?.deployment).toBeUndefined();
  });

  it("uses other people's actions only by commit", () => {
    const used = Object.values(promote.jobs)
      .flatMap(({ steps = [] }) => steps.flatMap(({ uses }) => uses ?? []))
      .filter((action) => !action.startsWith("./"));
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe("promotions that meet", () => {
  it("wait for each other, reading included, and none is stopped or dropped", () => {
    expect(promote.concurrency).toEqual({
      group: "promote-${{ github.ref }}",
      "cancel-in-progress": false,
      queue: "max",
    });
    // As long as the same release in deploy-staging.yml
    expect(release["timeout-minutes"]).toBe(
      staging.jobs.release!["timeout-minutes"]!,
    );
  });

  const check = (READ_IN: string, GITHUB_RUN_ATTEMPT: string) =>
    runStep(release.steps?.[0], {
      READ_IN,
      GITHUB_RUN_ATTEMPT,
      GITHUB_REF_NAME: "main",
    });

  it("refuse a digest from an earlier attempt, and say what to run", () => {
    expect(check("1", "1")).toMatchObject({ exitCode: 0, said: "" });
    expect(check("2", "2").exitCode).toBe(0);
    const { exitCode, said } = check("1", "2");
    expect(exitCode).toBe(1);
    expect(said).toStartWith("::error::");
    expect(said).toContain("gh workflow run promote.yml --ref main");
    // From the job that the digest comes from: another one can have run again without it
    expect(release.steps?.[0]?.env?.READ_IN).toBe(
      "${{ needs.source.outputs.attempt }}",
    );
    expect(source.outputs).toEqual({
      digest: "${{ steps.running.outputs.digest }}",
      attempt: "${{ github.run_attempt }}",
    });
  });
});

describe("who starts a promotion", () => {
  // Any other trigger, such as `workflow_run` or `workflow_call`, would let a merge do it
  it("is a person, and nothing else", () => {
    expect(promote.on).toEqual({ workflow_dispatch: null });
  });

  it("is never deploy-staging.yml, which releases only to staging", () => {
    const { jobs, permissions } = staging;
    // Another job, or one that calls a workflow, has to be added here on purpose
    expect(Object.keys(jobs)).toEqual(["ready", "build", "release"]);
    expect(Object.values(jobs).flatMap(({ uses }) => uses ?? [])).toEqual([]);
    // Parsed, so without the comments. Covers the workflow, the environment, the role and the commands
    expect(JSON.stringify(staging)).not.toMatch(/promot|production/i);
    // What GitHub asks for to start a workflow, also by its number
    for (const given of [permissions, ...Object.values(jobs)]) {
      expect(JSON.stringify(given)).not.toMatch(/"actions":"write"|write-all/);
    }
  });

  // A stored token could start any workflow, and a variable could turn that on
  it("is never deploy-staging.yml, which reads only the number of the AWS account", () => {
    // Also finds `secrets['X']`, `toJSON(secrets)` and `secrets: inherit`
    const read = JSON.stringify(staging).match(/(secrets|vars)\b[^\s}]*/gi);
    expect(read).toEqual(["secrets.AWS_ACCOUNT_ID"]);
  });
});
