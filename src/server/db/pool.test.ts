import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "bun:test";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { startFakePostgres } from "./fake-postgres";
import { createPool } from "./pool";

let server: Awaited<ReturnType<typeof startFakePostgres>>;
const region = process.env.AWS_REGION;

beforeAll(async () => {
  server = await startFakePostgres();
});
beforeEach(() => {
  process.env.AWS_REGION = "eu-central-1";
  server.passwords.length = 0;
  server.closed.length = 0;
});
afterEach(() => {
  if (region === undefined) delete process.env.AWS_REGION;
  else process.env.AWS_REGION = region;
});
afterAll(() => server.stop());

const onLostConnection = () => {};
const withToken = (getAuthToken: () => Promise<string>) => ({
  onLostConnection,
  createSigner: () => ({ getAuthToken }),
});

it("signs in each new connection with its own token, not with the password of the URL", async () => {
  const signed: object[] = [];
  let tokens = 0;
  const pool = createPool(
    `postgres://app%40team:from-url@127.0.0.1:${server.port}/main?sslmode=no-verify`,
    "aws-iam",
    {
      onLostConnection,
      createSigner: (config) => {
        signed.push(config);
        return { getAuthToken: async () => `token-${++tokens}` };
      },
    },
  );

  const first = await pool.connect();
  const second = await pool.connect();
  first.release();
  // This one is open already, so it needs no token
  const again = await pool.connect();
  again.release();
  second.release();
  await pool.end();

  expect(signed).toEqual([
    { hostname: "127.0.0.1", port: server.port, username: "app@team" },
  ]);
  expect(server.passwords).toEqual(["token-1", "token-2"]);
});

it("closes the connection when it can't make a token", async () => {
  const pool = createPool(
    `postgres://app@127.0.0.1:${server.port}/main?sslmode=no-verify`,
    "aws-iam",
    withToken(() => Promise.reject(new Error("no credentials"))),
  );

  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(pool.connect()).rejects.toThrow("no credentials");
  }
  expect(server.closed).toHaveLength(3);
  // The server never closes them, so without the client this waits until the test fails
  await Promise.all(server.closed);
  await pool.end();
});

it("refuses a certificate that it can't verify, and sends it no token", async () => {
  const pool = createPool(
    `postgres://app@127.0.0.1:${server.port}/main`,
    "aws-iam",
    withToken(async () => "token"),
  );

  await expect(pool.connect()).rejects.toThrow(/self.signed/i);
  await pool.end();
  expect(server.passwords).toEqual([]);
});

it.each(["postgres:///main", "postgres://db.test/main"])(
  "refuses %s, where the host or the user is missing",
  (url) => {
    expect(() => createPool(url, "aws-iam", { onLostConnection })).toThrow(
      "DATABASE_URL needs a host and a user",
    );
  },
);

it("refuses an empty region", () => {
  process.env.AWS_REGION = "";
  expect(() =>
    createPool("postgres://app@db.test/main", "aws-iam", { onLostConnection }),
  ).toThrow("AWS_REGION is empty");
});

it("does not show a URL that it can't read", () => {
  // Random, because the error holds paths, and a folder can have any name
  const password = `sec/${randomBytes(8).toString("hex")}`;
  let error: unknown;
  try {
    createPool(`postgres://app:${password}@db.test:5432/main`, "aws-iam", {
      onLostConnection,
    });
  } catch (thrown) {
    error = thrown;
  }
  expect(Bun.inspect(error)).toContain("DATABASE_URL is not a valid URL");
  expect(
    JSON.stringify(error, Object.getOwnPropertyNames(error)),
  ).not.toContain(password);
});

const hasIPv6 = Object.values(networkInterfaces())
  .flat()
  .some((address) => address?.address === "::1");

it.skipIf(!hasIPv6)("reaches a server with an IPv6 address", async () => {
  const ipv6 = await startFakePostgres({ host: "::1" });
  const signed: object[] = [];
  const pool = createPool(
    `postgres://user@[::1]:${ipv6.port}/db?sslmode=no-verify`,
    "aws-iam",
    {
      onLostConnection,
      createSigner: (config) => {
        signed.push(config);
        return { getAuthToken: async () => "token" };
      },
    },
  );
  try {
    (await pool.connect()).release();
  } finally {
    await pool.end();
    ipv6.stop();
  }

  expect(signed).toEqual([
    { hostname: "::1", port: ipv6.port, username: "user" },
  ]);
  expect(ipv6.passwords).toEqual(["token"]);
});

// In a process of its own, with the app's real pool and logger: the tests replace that pool, and
// what must not happen is that the process stops
it.each([{}, { DB_AUTH: "aws-iam" }])(
  "logs an idle connection that the server drops, and goes on, with %p",
  async (auth) => {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "-e",
        `const { db } = await import("@/server/db");
         const client = await db.$client.connect();
         const ended = new Promise((resolve) => client.once("end", resolve));
         client.release();
         console.log("idle");
         await ended;
         (await db.$client.connect()).release();
         console.log("connected again");
         process.exit();`,
      ],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          DATABASE_URL: `postgres://app:url-secret@127.0.0.1:${server.port}/main?sslmode=no-verify`,
          BETTER_AUTH_SECRET: "fake-secret-for-tests-only-0123456789",
          RESEND_API_KEY: "re_fake",
          // The token is made here, without a call to AWS
          AWS_REGION: "eu-central-1",
          AWS_ACCESS_KEY_ID: "fake",
          AWS_SECRET_ACCESS_KEY: "fake",
          ...auth,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      const before = output;
      output += decoder.decode(chunk, { stream: true });
      if (!before.includes("idle\n") && output.includes("idle\n"))
        server.drop();
    }
    const stderr = await new Response(child.stderr).text();

    expect({ status: await child.exited, stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    expect(output).toContain("connected again");
    const line = output
      .split("\n")
      .find((text) => text.includes("Lost an idle database connection"));
    expect(JSON.parse(line ?? "{}")).toMatchObject({
      level: 40,
      error: { message: "Connection terminated unexpectedly" },
    });
    expect(server.passwords).toHaveLength(2);
    for (const password of server.passwords) {
      expect(output).not.toContain(password);
    }
  },
);
