import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "load-env-"));
  writeFileSync(join(dir, ".env"), 'DATABASE_URL="shared"\nSECRET=from-env\n');
  writeFileSync(join(dir, ".env.local"), "DATABASE_URL=branch\n");
  writeFileSync(
    join(dir, "print.ts"),
    `import ${JSON.stringify(join(import.meta.dir, "load-env.ts"))};
console.log(process.env.DATABASE_URL, process.env.SECRET);`,
  );
});

afterAll(() => rmSync(dir, { recursive: true }));

/** Run with bun's own .env loading off, so only load-env decides. */
function load(env: Record<string, string>): string {
  const { stdout } = Bun.spawnSync(
    [process.execPath, "--env-file=/dev/null", "print.ts"],
    { cwd: dir, env },
  );
  return stdout.toString().trim();
}

describe("load-env", () => {
  test(".env.local wins over .env", () => {
    expect(load({})).toBe("branch from-env");
  });

  test(".env.local wins when drizzle-kit has already loaded .env", () => {
    expect(load({ DATABASE_URL: "shared" })).toBe("branch from-env");
  });

  test("a value set in the shell wins over both files", () => {
    expect(load({ DATABASE_URL: "shell" })).toBe("shell from-env");
  });
});
