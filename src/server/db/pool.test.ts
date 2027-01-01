import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "bun:test";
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

const withToken = (getAuthToken: () => Promise<string>) => ({
  createSigner: () => ({ getAuthToken }),
});

it("signs in each new connection with its own token, not with the password of the URL", async () => {
  const signed: object[] = [];
  let tokens = 0;
  const pool = createPool(
    `postgres://app%40team:from-url@127.0.0.1:${server.port}/main?sslmode=no-verify`,
    "aws-iam",
    {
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
    expect(() => createPool(url, "aws-iam")).toThrow(
      "DATABASE_URL needs a host and a user",
    );
  },
);

it("refuses an empty region", () => {
  process.env.AWS_REGION = "";
  expect(() => createPool("postgres://app@db.test/main", "aws-iam")).toThrow(
    "AWS_REGION is empty",
  );
});

it("does not show a URL that it can't read", () => {
  let error: unknown;
  try {
    createPool("postgres://app:sec/ret@db.test:5432/main", "aws-iam");
  } catch (thrown) {
    error = thrown;
  }
  expect(Bun.inspect(error)).toContain("DATABASE_URL is not a valid URL");
  expect(
    JSON.stringify(error, Object.getOwnPropertyNames(error)),
  ).not.toContain("sec/ret");
});
