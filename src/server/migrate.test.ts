import { expect, it } from "bun:test";
import { spawnSync } from "node:child_process";

/** Runs the migrations with only these variables. */
function migrate(env: Record<string, string>) {
  const { status, stderr } = spawnSync(
    process.execPath,
    ["--no-env-file", "src/server/migrate.ts", "src/server/db/migrations"],
    { encoding: "utf8", env: { PATH: process.env.PATH, ...env } },
  );
  return { status, stderr };
}

it("fails and says why when it can't reach the database", () => {
  // Nothing listens on port 1
  const { status, stderr } = migrate({
    DATABASE_URL: "postgres://app:secret@127.0.0.1:1/main",
  });

  expect(status).toBe(1);
  expect(stderr).toContain("Migrations failed");
  expect(stderr).toContain("ECONNREFUSED");
  expect(stderr).not.toContain("secret");
});

it("fails on settings that it can't use", () => {
  const missing = migrate({});
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("DATABASE_URL is not set");

  const wrong = migrate({
    DATABASE_URL: "postgres://app@127.0.0.1:1/main",
    DB_AUTH: "iam",
  });
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain('DB_AUTH is "iam"');

  const unreadable = migrate({ DATABASE_URL: "app:secret@nowhere" });
  expect(unreadable.status).toBe(1);
  expect(unreadable.stderr).not.toContain("secret");
});
