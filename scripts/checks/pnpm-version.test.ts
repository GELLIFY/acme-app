import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "pnpm-version-"));
afterAll(() => rmSync(folder, { recursive: true }));

/** Runs the check with a pnpm that does this for `pnpm --version`. */
function check(command: string) {
  const pnpm = join(folder, "pnpm");
  writeFileSync(pnpm, `#!/bin/sh\n${command}\n`);
  chmodSync(pnpm, 0o755);

  const { exitCode, stderr } = Bun.spawnSync(
    [process.execPath, "--no-env-file", "scripts/checks/pnpm-version.ts"],
    { env: { ...process.env, PATH: `${folder}:${process.env.PATH}` } },
  );
  return { exitCode, message: stderr.toString() };
}

describe("pnpm version check", () => {
  it.each(["12.30.1", "12.31.0", "13.0.0", "13.0.0-rc.1"])(
    "accepts pnpm %s",
    (version) => {
      expect(check(`echo ${version}`)).toEqual({ exitCode: 0, message: "" });
    },
  );

  it.each(["12.30.1-rc.1", "12.30.0", "12.9.0", "12.0.0", "11.9.9", "10.20.0"])(
    "refuses pnpm %s, and says which one it found",
    (version) => {
      const { exitCode, message } = check(`echo ${version}`);
      expect(exitCode).toBe(1);
      expect(message).toContain(`"${version}"`);
    },
  );

  it.each(["exit 0", "echo 12.30.1; exit 1", "echo 'an error about 12.30.1'"])(
    "refuses a pnpm that doesn't give its version: %s",
    (command) => {
      expect(check(command).exitCode).toBe(1);
    },
  );
});
