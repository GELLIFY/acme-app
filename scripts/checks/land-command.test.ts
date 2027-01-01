import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "land-command-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** Runs the check on the app's package.json with these changes to its scripts. */
function check(scripts: Record<string, string | undefined>) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  manifest.scripts = { ...manifest.scripts, ...scripts };
  const file = join(folder, "package.json");
  writeFileSync(file, JSON.stringify(manifest));

  const { exitCode, stderr } = Bun.spawnSync([
    process.execPath,
    "scripts/checks/land-command.ts",
    file,
  ]);
  return { exitCode, message: stderr.toString() };
}

describe("land command check", () => {
  it("passes the app's own package.json", () => {
    expect(check({})).toEqual({ exitCode: 0, message: "" });
  });

  it.each([
    "bash scripts/land.sh",
    "/bin/bash scripts/land.sh --head",
    "/bin/bash scripts/land.sh && echo done",
    "/bin/bash scripts/other.sh",
    "gh pr merge --squash",
    "",
  ])("fails when land is %j, and says so", (land) => {
    const { exitCode, message } = check({ land });
    expect(exitCode).toBe(1);
    expect(message).toContain(`land is ${JSON.stringify(land)}, not "/bin/`);
  });

  it("fails when land is missing", () => {
    const { exitCode, message } = check({ land: undefined });
    expect(exitCode).toBe(1);
    expect(message).toContain("land is missing");
  });

  it.each(["preland", "postland"])("fails when there is a %s", (name) => {
    for (const script of ["echo hello", ""]) {
      const { exitCode, message } = check({ [name]: script });
      expect(exitCode).toBe(1);
      expect(message).toContain(`${name} has to go`);
    }
  });

  it("runs in `pnpm check`", () => {
    expect(readFileSync("scripts/check.sh", "utf8")).toContain(
      "\nif ! bun scripts/checks/land-command.ts; then\n",
    );
  });
});
