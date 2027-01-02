import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YAML } from "bun";

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
  env?: Record<string, string>;
};
type Workflow = {
  on: { schedule: { cron: string }[]; workflow_dispatch: object };
  permissions: Record<string, string>;
  jobs: Record<string, { permissions?: object; steps: Step[] }>;
};
const workflow = YAML.parse(
  readFileSync(".github/workflows/measures.yml", "utf8"),
) as Workflow;
const steps = workflow.jobs.measures?.steps ?? [];
const step = (name: string) => {
  const found = steps.find((one) => one.name === name);
  if (!found) throw new Error(`The workflow has no step called ${name}`);
  return found;
};

/** Runs the shell of a step like GitHub does, with a pnpm that only prints what it was given. */
function argumentsOf({ run = "exit 99" }: Step, env: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), "measures-"));
  try {
    const pnpm = join(folder, "pnpm");
    writeFileSync(pnpm, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
    chmodSync(pnpm, 0o755);
    const { stdout } = spawnSync("bash", ["-e", "-c", run], {
      encoding: "utf8",
      env: { PATH: `${folder}:${process.env.PATH}`, ...env },
    });
    return stdout.trim().split("\n");
  } finally {
    rmSync(folder, { recursive: true });
  }
}

describe("the weekly measures", () => {
  it("run every Monday and by hand, and can only read", () => {
    expect(workflow.on.schedule).toEqual([{ cron: "30 5 * * 1" }]);
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.permissions).toEqual({
      actions: "read",
      checks: "read",
      contents: "read",
      deployments: "read",
      "pull-requests": "read",
      statuses: "read",
    });
    for (const job of Object.values(workflow.jobs)) {
      expect(job.permissions).toBeUndefined();
    }
  });

  it("are red when a step fails", () => {
    for (const part of [...Object.values(workflow.jobs), ...steps]) {
      expect(part).not.toHaveProperty("continue-on-error");
    }
  });

  it("keep the file that was counted", () => {
    const keep = step("Keep the file");
    expect(keep.uses).toStartWith("actions/upload-artifact@");
    expect(keep.if).toBeUndefined();
    expect(keep.with).toMatchObject({
      path: "measures.json",
      "if-no-files-found": "error",
    });
  });

  it("give the token only to the count, and the key only to the sending", () => {
    const having = (text: string) =>
      steps
        .filter((one) => JSON.stringify(one).includes(text))
        .map(({ name }) => name);
    expect(having("github.token")).toEqual(["Count"]);
    expect(having("secrets.")).toEqual(["Send them to the telemetry backend"]);
    // Nor to all of them at once
    expect(workflow).not.toHaveProperty("env");
    expect(workflow.jobs.measures).not.toHaveProperty("env");
  });

  it("count the last seven days, or the days that someone gave", () => {
    const count = step("Count");
    const file = ["measures", "--file", "measures.json"];
    // What GitHub gives for an input that is empty, as on a Monday
    expect(argumentsOf(count, { FROM: "", TO: "" })).toEqual(file);
    expect(
      argumentsOf(count, { FROM: "2027-01-04", TO: "$(id); x y" }),
    ).toEqual([...file, "--from", "2027-01-04", "--to", "$(id); x y"]);
  });

  it("send only the last seven days, with the variables of the app", () => {
    const send = step("Send them to the telemetry backend");
    expect(send.if).toBe("${{ !inputs.from && !inputs.to }}");
    expect(send.env).toEqual({
      OTEL_EXPORTER_OTLP_ENDPOINT: "${{ vars.OTEL_EXPORTER_OTLP_ENDPOINT }}",
      OTEL_EXPORTER_OTLP_HEADERS: "${{ secrets.OTEL_EXPORTER_OTLP_HEADERS }}",
    });
    // After the file is kept, so a backend that is down doesn't cost the numbers
    const names = steps.map(({ name }) => name);
    expect(names.indexOf("Keep the file")).toBeLessThan(
      names.indexOf("Send them to the telemetry backend"),
    );
  });
});
