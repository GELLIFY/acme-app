import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "test-summary-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** Whether the check accepts this output of `bun test`. */
function accepts(output: string) {
  const file = join(folder, "output.txt");
  writeFileSync(file, output);
  const { exitCode } = Bun.spawnSync([
    process.execPath,
    "scripts/checks/test-summary.ts",
    file,
  ]);
  return exitCode === 0;
}

/** Runs the real `bun test` on this one test file, in a folder of its own. */
function bunTest(
  code: string,
  env: Record<string, string | undefined> = {},
  ...args: string[]
) {
  const cwd = mkdtempSync(join(folder, "run-"));
  writeFileSync(
    join(cwd, "a.test.ts"),
    `import { expect, it } from "bun:test";\n${code}`,
  );
  const { NO_COLOR: _, FORCE_COLOR: __, ...inherited } = process.env;
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    [process.execPath, "test", ...args],
    { cwd, env: { ...inherited, ...env } },
  );
  return { exitCode, output: stdout.toString() + stderr.toString() };
}

const passing = 'it("passes", () => expect(1).toBe(1));';
const failing = 'it("fails", () => expect(1).toBe(2));';

describe("test summary check", () => {
  it.each([
    { NO_COLOR: "1" },
    { FORCE_COLOR: "1" },
    { GITHUB_ACTIONS: "true" },
  ])("accepts a run that passes, with %j", (env) => {
    const { exitCode, output } = bunTest(passing, env);
    expect(exitCode).toBe(0);
    expect(output.includes("\u001b[")).toBe("FORCE_COLOR" in env);
    expect(accepts(output)).toBe(true);
  });

  it("accepts skipped tests next to one that passes", () => {
    expect(
      accepts(bunTest(`${passing}\nit.skip("later", () => {});`).output),
    ).toBe(true);
  });

  it.each([{ NO_COLOR: "1" }, { FORCE_COLOR: "1" }])(
    "refuses a run with a failure, with %j",
    (env) => {
      expect(accepts(bunTest(`${passing}\n${failing}`, env).output)).toBe(
        false,
      );
    },
  );

  it("refuses a run that the code under test ended with exit code 0", () => {
    const { exitCode, output } = bunTest(
      `${passing}\n${failing}\nit("ends", () => process.exit(0));`,
    );
    expect(exitCode).toBe(0);
    expect(accepts(output)).toBe(false);
  });

  it.each([
    "process.exit(0)",
    "(process as unknown as { reallyExit(code: number): void }).reallyExit(0)",
  ])("fails the run itself when the app's test setup is loaded: %s", (end) => {
    const code = `${passing}\nit("ends", () => ${end});`;
    const setup = join(process.cwd(), "src/tests/happydom.ts");
    expect(bunTest(code).exitCode).toBe(0);

    const { exitCode, output } = bunTest(code, {}, "--preload", setup);
    expect(exitCode).toBe(1);
    expect(output).toContain("process.exit was called during the tests");
    expect(output).not.toContain("Maximum call stack");
  });

  it("refuses a run where every test is skipped", () => {
    const { exitCode, output } = bunTest('it.skip("later", () => {});');
    expect(exitCode).toBe(0);
    expect(accepts(output)).toBe(false);
  });

  it.each([
    ["nothing", ""],
    ["no last line", " 3 pass\n 0 fail\n 3 expect() calls\n"],
    ["no pass count", " 0 fail\nRan 3 tests across 1 file. [1.00ms]\n"],
    ["no fail count", " 3 pass\nRan 3 tests across 1 file. [1.00ms]\n"],
    [
      "a summary that isn't the end",
      " 3 pass\n 0 fail\nRan 3 tests across 1 file. [1.00ms]\n\nmore output\n",
    ],
  ])("refuses %s", (_name, output) => {
    expect(accepts(output)).toBe(false);
  });
});
