import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "package-versions-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** Runs the check on the app's package.json with these changes to it. */
function check(changes: Record<string, Record<string, string | undefined>>) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  for (const [section, versions] of Object.entries(changes)) {
    manifest[section] = { ...manifest[section], ...versions };
  }
  const file = join(folder, "package.json");
  writeFileSync(file, JSON.stringify(manifest));

  const { exitCode, stderr } = Bun.spawnSync([
    process.execPath,
    "scripts/checks/package-versions.ts",
    file,
  ]);
  return { exitCode, message: stderr.toString() };
}

describe("package versions check", () => {
  it("passes the app's own package.json", () => {
    expect(check({})).toEqual({ exitCode: 0, message: "" });
  });

  it.each([
    "link:tools/lint",
    "file:tools/lint",
    "workspace:*",
    "npm:other@1.0.0",
    "github:someone/oxlint",
    "git+https://example.com/oxlint.git",
    "https://example.com/oxlint-1.0.0.tgz",
    "catalog:",
    "^1.0.0",
    "latest",
  ])("fails when a tool is %s, and names it", (version) => {
    const { exitCode, message } = check({
      devDependencies: { oxlint: version },
    });
    expect(exitCode).toBe(1);
    expect(message).toContain(`oxlint is "${version}"`);
  });

  it.each([
    "oxlint-tsgolint",
    "@shadcn/lint",
    "oxfmt",
    "typescript",
    "vite",
    "@vitejs/plugin-react",
    "@testing-library/jest-dom",
    "a-new-package",
  ])("also covers %s", (tool) => {
    const { exitCode, message } = check({
      devDependencies: { [tool]: "link:tools/fake" },
    });
    expect(exitCode).toBe(1);
    expect(message).toContain(`${tool} is "link:tools/fake"`);
  });

  it("fails when a second section swaps the tool", () => {
    const { exitCode, message } = check({
      dependencies: { oxlint: "link:tools/lint" },
    });
    expect(exitCode).toBe(1);
    expect(message).toContain('oxlint is "link:tools/lint"');
  });

  it("fails when a tool is missing, because another package could take its command", () => {
    const { exitCode, message } = check({
      devDependencies: { oxlint: undefined },
    });
    expect(exitCode).toBe(1);
    expect(message).toContain("oxlint is missing");
  });

  it.each(["1.0.0-beta.2", "^1.2.3", "~1.2.3"])(
    "allows a package that isn't a tool to be %s",
    (version) => {
      expect(check({ dependencies: { a: version } }).exitCode).toBe(0);
    },
  );
});
