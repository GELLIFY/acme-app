import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { YAML } from "bun";

// The scripts are inline in the workflows, so the tests run that text and not a copy of it
type Step = { name?: string; run?: string; with?: { script?: string } };
type Job = {
  if?: string;
  needs?: string;
  environment?: string;
  steps: Step[];
};
type Workflow = {
  on: { push?: object };
  concurrency: { group: string };
  jobs: Record<string, Job>;
};
const read = <T = Workflow>(file: string) =>
  YAML.parse(readFileSync(`.github/workflows/${file}`, "utf8")) as T;

/** Runs the shell of a step like GitHub does, and returns what it says and hands on. */
function runStep(step: Step | undefined, env: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), "step-"));
  const output = join(folder, "output");
  writeFileSync(output, "");
  try {
    const { status, stdout } = spawnSync(
      "bash",
      ["-eo", "pipefail", "-c", step?.run ?? "exit 99"],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env },
      },
    );
    return { status, stdout, outputs: readFileSync(output, "utf8") };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

describe("CI", () => {
  it("also tests main, in a group that no other event shares", () => {
    const { on, concurrency } = read("ci.yml");
    expect(on.push).toEqual({ branches: ["main"] });
    expect(concurrency.group).toBe(
      "ci-${{ github.event_name }}-${{ github.ref }}",
    );
  });
});

describe("dependency review", () => {
  const jobs = read("security.yml").jobs;
  const script = runInThisContext(
    `(async ({ github, context, core }) => {${jobs.review_available?.steps[0]?.with?.script}\n})`,
  ) as (tools: object) => Promise<void>;

  /** The `available` output when GitHub answers the question like this. */
  async function available(answer: () => unknown) {
    const outputs: Record<string, string> = {};
    await script({
      github: { request: async () => answer() },
      context: {
        repo: { owner: "acme", repo: "app" },
        payload: { pull_request: { base: { sha: "a" }, head: { sha: "b" } } },
      },
      core: {
        setOutput: (name: string, value: string) => {
          outputs[name] = value;
        },
        notice: () => {},
        warning: () => {},
      },
    });
    return outputs.available;
  }
  const refuse = (status: number, message: string) => () => {
    throw Object.assign(new Error(message), {
      status,
      response: { data: { message } },
    });
  };

  it("is skipped only when GitHub says that the repository doesn't have it", async () => {
    expect(await available(refuse(403, "Forbidden"))).toBe("false");

    expect(await available(() => ({ data: [] }))).toBeUndefined();
    for (const answer of [
      refuse(403, "Resource not accessible by integration"),
      refuse(403, "API rate limit exceeded"),
      refuse(404, "Not Found"),
      refuse(500, "Forbidden"),
    ]) {
      expect(await available(answer)).toBeUndefined();
    }
  });

  it("asks only in private repositories, and runs in the others", () => {
    expect(jobs.review_available?.if).toBe(
      "${{ github.event_name == 'pull_request' && github.event.repository.private }}",
    );
    expect(jobs.dependency_review?.needs).toBe("review_available");
    expect(jobs.dependency_review?.if).toBe(
      "${{ !cancelled() && github.event_name == 'pull_request' && needs.review_available.outputs.available != 'false' }}",
    );
  });
});

describe("without an AWS account", () => {
  const jobs = read("preview-pool.yml").jobs;
  const look = (CONNECTED: string, GITHUB_EVENT_NAME: string) =>
    runStep(jobs.aws_connected?.steps[0], { CONNECTED, GITHUB_EVENT_NAME });

  it.each(["schedule", "workflow_run"])(
    "the preview pool does nothing on %s",
    (event) => {
      const { status, stdout, outputs } = look("false", event);
      expect(status).toBe(0);
      expect(stdout).toContain("::notice::Nothing to do");
      expect(outputs).toBe("connected=false\n");
    },
  );

  it("the preview pool fails when a person starts it", () => {
    const { status, stdout } = look("false", "workflow_dispatch");
    expect(status).toBe(1);
    expect(stdout).toContain("::error::AWS is not connected");
  });

  it("the preview pool runs once there is an account", () => {
    const { status, stdout, outputs } = look("true", "schedule");
    expect([status, stdout, outputs]).toEqual([0, "", "connected=true\n"]);
    expect(jobs.tidy?.needs).toBe("aws_connected");
    expect(jobs.tidy?.if).toBe(
      "needs.aws_connected.outputs.connected == 'true'",
    );
    // GitHub would create it, without rules, as soon as the job starts
    expect(jobs.aws_connected?.environment).toBeUndefined();
  });

  it("the sign-in stops before it asks AWS", () => {
    const action = read<{ runs: { steps: Step[] } }>("aws-sign-in/action.yml");
    const [stop] = action.runs.steps;
    const refused = runStep(stop, { ACCOUNT: "" });
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain("::error::AWS is not connected");

    const passed = runStep(stop, { ACCOUNT: "123456789012" });
    expect([passed.status, passed.stdout]).toEqual([0, ""]);
  });
});
