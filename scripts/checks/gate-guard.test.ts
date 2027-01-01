import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { YAML } from "bun";

type ChangedFile = { filename: string; previous_filename?: string };

// The script is inline in the workflow, so the tests run that text and not a copy of it
const workflow = YAML.parse(
  readFileSync(".github/workflows/gate-guard.yml", "utf8"),
) as {
  permissions: unknown;
  jobs: {
    gate_guard: {
      name: string;
      steps: { uses: string; with: { script: string } }[];
    };
  };
};
const job = workflow.jobs.gate_guard;
const script = runInThisContext(
  `(async ({ github, context, core }) => {${job.steps[0]?.with.script}\n})`,
) as (tools: object) => Promise<void>;

/** What the guard says about a pull request with these files. Nothing means it passes. */
async function guard(files: ChangedFile[], changedFiles = files.length) {
  const failures: string[] = [];
  await script({
    github: {
      rest: { pulls: { listFiles: {} } },
      paginate: async () => files,
    },
    context: {
      repo: { owner: "acme", repo: "app" },
      payload: { pull_request: { number: 1, changed_files: changedFiles } },
    },
    core: { setFailed: (message: string) => failures.push(message) },
  });
  return failures.join("\n");
}

const changed = (...paths: string[]) => paths.map((filename) => ({ filename }));

const checks = [
  ".github/workflows/ci.yml",
  ".claude/settings.json",
  "scripts/check.sh",
  "scripts/checks/migrations.ts",
  "scripts/checks/gate-guard.test.ts",
  "scripts/land.sh",
  "scripts/land.test.ts",
  "scripts/vite/import-boundaries.ts",
  "src/tests/testing-db.ts",
  "src/tests/http.test.ts",
  "vite.config.ts",
  "vite.config.js",
  "vite.aws.config.ts",
  "pnpm-workspace.yaml",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
  ".oxlintrc.json",
  ".oxfmtrc.json",
  "tsconfig.json",
  "bunfig.toml",
  "AGENTS.md",
  "CLAUDE.md",
  "src/server/.oxlintrc.json",
  "src/.oxlintrc.jsonc",
  "src/oxlint.config.ts",
  "src/oxlint.config.mts",
  "src/.oxfmtrc.jsonc",
  "src/oxfmt.config.ts",
  "src/oxfmt.config.mts",
  "src/tsconfig.json",
  ".gitignore",
  "src/.gitignore",
  ".eslintignore",
  "src/.prettierignore",
  ".editorconfig",
  "node_modules/.cache/tsbuildinfo.json",
  "src/node_modules/a/index.test.ts",
  "node_modules",
];
const product = [
  "src/server/app.ts",
  "src/testsuite.ts",
  "src/latest.ts",
  "scripts/check.sh.ts",
  "scripts/land.sh.ts",
  "scripts/land.ts",
  "other/scripts/land.sh",
  "scripts/dev.ts",
  "package.json",
  "other/.github/file",
  "src/node_modules.ts",
  "src/routes/x.test.tsx",
  "src/routes/_app/x.test.ts",
];

describe("gate guard", () => {
  it("passes a pull request with only checks", async () => {
    expect(await guard(changed(...checks))).toBe("");
  });

  it("passes a pull request with only product", async () => {
    expect(await guard(changed(...product))).toBe("");
  });

  it.each(checks)("fails %s together with product", async (path) => {
    const message = await guard(changed(path, "src/main.tsx"));
    expect(message).toContain(path);
    expect(message).toContain("src/main.tsx");
  });

  it.each(product)("fails %s together with a check", async (path) => {
    expect(await guard(changed(path, "scripts/check.sh"))).toContain(path);
  });

  it("fails a rename between product and checks, in either direction", async () => {
    const [inProduct, inChecks] = ["src/libs/a.ts", "src/tests/a.ts"];
    expect(
      await guard([{ filename: inChecks, previous_filename: inProduct }]),
    ).toContain(inProduct);
    expect(
      await guard([{ filename: inProduct, previous_filename: inChecks }]),
    ).toContain(inChecks);
  });

  it("lets tests, documentation and skills go with either side", async () => {
    const either = [
      "src/server/app.test.ts",
      "src/components/todo/create-todo-form.test.tsx",
      "docs/agents/build.md",
      "README.md",
      ".agents/skills/shadcn/SKILL.md",
      "skills-lock.json",
    ];
    expect(await guard(changed(...either, "scripts/check.sh"))).toBe("");
    expect(await guard(changed(...either, "src/main.tsx"))).toBe("");
  });

  it("fails when GitHub doesn't list every file", async () => {
    expect(await guard(changed("src/main.tsx"), 3001)).toContain("1 of 3001");
  });

  it("only reads the pull request, and never checks out its code", () => {
    expect(job.name).toBe("Gate guard");
    expect(workflow.permissions).toEqual({ "pull-requests": "read" });
    expect(job.steps).toHaveLength(1);
    expect(job.steps[0]?.uses).toStartWith("actions/github-script@");
  });
});
