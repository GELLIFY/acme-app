import { afterAll, beforeAll, expect, it } from "bun:test";
import { startFakePostgres } from "./db/fake-postgres";

let server: Awaited<ReturnType<typeof startFakePostgres>>;
beforeAll(async () => {
  server = await startFakePostgres();
});
afterAll(() => server.stop());

/** Runs the migrations with only these variables. */
async function migrate(env: Record<string, string>, ...args: string[]) {
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "src/server/migrate.ts",
      "src/server/db/migrations",
      ...args,
    ],
    {
      env: { PATH: process.env.PATH, ...env },
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const stderr = await new Response(child.stderr).text();
  return { status: await child.exited, stderr };
}

it("fails and says why when it can't reach the database", async () => {
  // Nothing listens on port 1
  const { status, stderr } = await migrate({
    DATABASE_URL: "postgres://app:secret@127.0.0.1:1/main",
  });

  expect(status).toBe(1);
  expect(stderr).toContain("Migrations failed");
  expect(stderr).toContain("ECONNREFUSED");
  expect(stderr).not.toContain("secret");
});

it("fails on settings that it can't use", async () => {
  const missing = await migrate({});
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("DATABASE_URL is not set");

  const wrong = await migrate({
    DATABASE_URL: "postgres://app@127.0.0.1:1/main",
    DB_AUTH: "iam",
  });
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain('DB_AUTH is "iam"');

  const unreadable = await migrate({
    DATABASE_URL: "app:secret@nowhere",
    // pg finds no host in that URL, and would try the database on this machine
    PGHOST: "127.0.0.1",
    PGPORT: "1",
  });
  expect(unreadable.status).toBe(1);
  expect(unreadable.stderr).toContain("127.0.0.1:1");
  expect(unreadable.stderr).not.toContain("secret");

  const timeout = await migrate(
    { DATABASE_URL: "postgres://app@127.0.0.1:1/main" },
    "--timeout=soon",
  );
  expect(timeout.status).toBe(1);
  expect(timeout.stderr).toContain("--timeout");
});

// Less than the 30 seconds it waits for a connection: it must not need them to end
it("ends at once when it can't make a token", async () => {
  const { status, stderr } = await migrate({
    DATABASE_URL: `postgres://app@127.0.0.1:${server.port}/main?sslmode=no-verify`,
    DB_AUTH: "aws-iam",
    // Keys but no region, and nowhere else to look for one. It fails before any call to AWS
    AWS_ACCESS_KEY_ID: "fake",
    AWS_SECRET_ACCESS_KEY: "fake",
    AWS_CONFIG_FILE: "/dev/null",
    AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
    AWS_EC2_METADATA_DISABLED: "true",
  });

  expect(status).toBe(1);
  expect(stderr).toContain("Region is missing");
}, 5000);

it("gives up when the database stops answering", async () => {
  const { status, stderr } = await migrate(
    { DATABASE_URL: `postgres://app:secret@127.0.0.1:${server.port}/main` },
    "--timeout=1",
  );

  expect(status).toBe(1);
  expect(stderr).toContain("Migrations failed: not finished after 1 seconds");
}, 5000);

it("says when it gave up because another run holds the lock", async () => {
  const locked = await startFakePostgres({ lockHeld: true });
  const { status, stderr } = await migrate(
    { DATABASE_URL: `postgres://app:secret@127.0.0.1:${locked.port}/main` },
    "--timeout=1",
  );
  locked.stop();

  expect(status).toBe(1);
  expect(stderr).toContain(
    "not finished after 1 seconds, because another run holds the lock",
  );
}, 5000);
